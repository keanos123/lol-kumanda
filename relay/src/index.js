// LoL Kumanda - aracı sunucu (Cloudflare Worker + Durable Object)
// Her eşleşme kodu (key) kendi "odasını" açar. Odada 1 PC ve birden fazla telefon olabilir.
// Sunucu mesajların içine bakmaz, sadece PC <-> telefon arasında taşır.
import { DurableObject } from "cloudflare:workers";

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const role = url.searchParams.get("role");
      const key = url.searchParams.get("key") || "";
      if (!["pc", "phone"].includes(role) || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) {
        return new Response("gecersiz istek", { status: 400 });
      }
      if (req.headers.get("Upgrade") !== "websocket") {
        return new Response("websocket bekleniyor", { status: 426 });
      }
      const id = env.ROOMS.idFromName(await sha256(key));
      return env.ROOMS.get(id).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Canlı tutma: "ping" -> "pong", Durable Object'i uyandırmadan cevaplanır.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  socketsOf(role) {
    return this.ctx.getWebSockets(role);
  }

  sendAll(role, obj) {
    const msg = typeof obj === "string" ? obj : JSON.stringify(obj);
    for (const ws of this.socketsOf(role)) {
      try { ws.send(msg); } catch {}
    }
  }

  async fetch(req) {
    const role = new URL(req.url).searchParams.get("role");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === "pc") {
      // Aynı kodla ikinci bir PC bağlanırsa eskisini kapat.
      for (const old of this.socketsOf("pc")) {
        try { old.close(4000, "baska PC baglandi"); } catch {}
      }
      this.ctx.acceptWebSocket(server, ["pc"]);
      this.sendAll("phone", { t: "pc", online: true });
      server.send(JSON.stringify({ t: "phones", n: this.socketsOf("phone").length }));
    } else {
      if (this.socketsOf("phone").length >= 5) {
        return new Response("cok fazla telefon", { status: 429 });
      }
      this.ctx.acceptWebSocket(server, ["phone"]);
      const pcOnline = this.socketsOf("pc").length > 0;
      server.send(JSON.stringify({ t: "pc", online: pcOnline }));
      this.sendAll("pc", { t: "phones", n: this.socketsOf("phone").length, join: true });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > 256 * 1024) return;
    const role = this.ctx.getTags(ws)[0];
    if (role === "pc") {
      this.sendAll("phone", message);
    } else {
      const pcs = this.socketsOf("pc");
      if (pcs.length === 0) {
        let id = null;
        try { id = JSON.parse(message).id; } catch {}
        ws.send(JSON.stringify({ t: "res", id, ok: false, error: "Bilgisayar çevrimdışı" }));
        return;
      }
      for (const pc of pcs) {
        try { pc.send(message); } catch {}
      }
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, "kapandi"); } catch {}
    this.afterLeave(ws);
  }

  async webSocketError(ws) {
    this.afterLeave(ws);
  }

  afterLeave(ws) {
    const role = this.ctx.getTags(ws)[0];
    if (role === "pc") {
      const stillOnline = this.socketsOf("pc").some((s) => s !== ws && s.readyState === 1);
      if (!stillOnline) this.sendAll("phone", { t: "pc", online: false });
    } else {
      const n = this.socketsOf("phone").filter((s) => s !== ws && s.readyState === 1).length;
      this.sendAll("pc", { t: "phones", n });
    }
  }
}
