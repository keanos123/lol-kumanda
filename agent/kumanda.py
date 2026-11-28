# -*- coding: utf-8 -*-
"""
LoL Kumanda - bilgisayar programı
LoL istemcisine (LCU) bağlanır, aracı sunucu üzerinden telefondan gelen komutları uygular.
"""
import base64
import ctypes
import json
import os
import re
import secrets
import ssl
import subprocess
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

import qrcode
import qrcode.image.svg
import requests
import urllib3
import websocket

urllib3.disable_warnings()

VERSION = "1.2"
try:
    from relay_url import RELAY_URL  # derleme sırasında oluşturulur
except Exception:
    RELAY_URL = ""

CONFIG_DIR = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "LolKumanda")
CONFIG_PATH = os.path.join(CONFIG_DIR, "config.json")
NO_WINDOW = 0x08000000

ACTIVE_PHASES = {"Lobby", "Matchmaking", "ReadyCheck", "ChampSelect"}
LCU_EVENTS = [
    "OnJsonApiEvent_lol-gameflow_v1_gameflow-phase",
    "OnJsonApiEvent_lol-matchmaking_v1_search",
    "OnJsonApiEvent_lol-matchmaking_v1_ready-check",
    "OnJsonApiEvent_lol-champ-select_v1_session",
    "OnJsonApiEvent_lol-lobby_v2_lobby",
    "OnJsonApiEvent_lol-lobby_v2_received-invitations",
    "OnJsonApiEvent_lol-perks_v1_currentpage",
]


# ----------------------------------------------------------------- yardımcılar

LOG_PATH = os.path.join(CONFIG_DIR, "kumanda.log")


def log(msg, console=True):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    if console:
        print(time.strftime("%H:%M:%S"), msg, flush=True)
    try:
        os.makedirs(CONFIG_DIR, exist_ok=True)
        if os.path.exists(LOG_PATH) and os.path.getsize(LOG_PATH) > 2_000_000:
            os.replace(LOG_PATH, LOG_PATH + ".old")
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def find_turn(s):
    """Benim eylemlerim ve şu an sırası gelen eylemim (yoksa None)."""
    me = s.get("localPlayerCellId")
    groups = s.get("actions") or []
    flat = [a for g in groups for a in g]
    mine = [a for a in flat if a.get("actorCellId") == me]
    cur = next((a for a in mine if a.get("isInProgress") and not a.get("completed")), None)
    if cur is None and ((s.get("timer") or {}).get("phase") == "BAN_PICK"):
        # isInProgress gelmezse: tamamlanmamış ilk grubu aktif say
        for g in groups:
            g = [a for a in g if a.get("type") in ("ban", "pick")]
            if any(not a.get("completed") for a in g):
                cur = next((a for a in g if a.get("actorCellId") == me and not a.get("completed")), None)
                break
    return flat, mine, cur


def load_config():
    os.makedirs(CONFIG_DIR, exist_ok=True)
    cfg = {}
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:
        pass
    first = "key" not in cfg
    if first:
        cfg["key"] = secrets.token_urlsafe(24)
    cfg.setdefault("autoAccept", False)
    save_config(cfg)
    return cfg, first


def save_config(cfg):
    os.makedirs(CONFIG_DIR, exist_ok=True)
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    os.replace(tmp, CONFIG_PATH)


def riot_installs():
    try:
        with open(r"C:\ProgramData\Riot Games\RiotClientInstalls.json", "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def league_dirs():
    dirs = []
    inst = riot_installs()
    for d in (inst.get("associated_client") or {}).keys():
        if "league" in d.lower():
            dirs.append(d)
    meta = r"C:\ProgramData\Riot Games\Metadata\league_of_legends.live\league_of_legends.live.product_settings.yaml"
    try:
        with open(meta, "r", encoding="utf-8") as f:
            m = re.search(r'product_install_full_path:\s*"?([^"\n]+)"?', f.read())
            if m:
                dirs.append(m.group(1).strip())
    except Exception:
        pass
    dirs.append(r"C:\Riot Games\League of Legends")
    seen, out = set(), []
    for d in dirs:
        n = os.path.normcase(os.path.normpath(d))
        if n not in seen:
            seen.add(n)
            out.append(d)
    return out


def riot_client_exe():
    inst = riot_installs()
    for k in ("rc_live", "rc_default"):
        p = inst.get(k)
        if p and os.path.exists(p):
            return p
    for p in (inst.get("associated_client") or {}).values():
        if p and os.path.exists(p):
            return p
    p = r"C:\Riot Games\Riot Client\RiotClientServices.exe"
    return p if os.path.exists(p) else None


def creds_from_process():
    """lockfile bulunamazsa LeagueClientUx.exe komut satırından port ve şifreyi okur."""
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "(Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\").CommandLine"],
            capture_output=True, text=True, timeout=10, creationflags=NO_WINDOW,
        ).stdout
        port = re.search(r"--app-port=(\d+)", out)
        tok = re.search(r"--remoting-auth-token=([\w-]+)", out)
        if port and tok:
            return int(port.group(1)), tok.group(1)
    except Exception:
        pass
    return None


class LcuError(Exception):
    pass


# ----------------------------------------------------------------- LCU

class LCU:
    def __init__(self):
        self.port = None
        self.token = None
        self.s = None
        self._last_proc_scan = 0

    def find_creds(self):
        for d in league_dirs():
            lf = os.path.join(d, "lockfile")
            try:
                with open(lf, "r", encoding="utf-8") as f:
                    parts = f.read().strip().split(":")
                if len(parts) >= 5:
                    return int(parts[2]), parts[3]
            except Exception:
                continue
        if time.time() - self._last_proc_scan > 15:
            self._last_proc_scan = time.time()
            return creds_from_process()
        return None

    def connect(self):
        c = self.find_creds()
        if not c:
            return False
        self.port, self.token = c
        s = requests.Session()
        s.auth = ("riot", self.token)
        s.verify = False
        s.headers["Accept"] = "application/json"
        self.s = s
        try:
            r = s.get(self.base + "/lol-gameflow/v1/gameflow-phase", timeout=3)
            return r.status_code < 500
        except Exception:
            return False

    @property
    def base(self):
        return f"https://127.0.0.1:{self.port}"

    def req(self, method, path, body=None, timeout=6):
        try:
            kw = {"timeout": timeout}
            if body is not None:
                kw["json"] = body
            r = self.s.request(method, self.base + path, **kw)
        except Exception as e:
            raise LcuError("LoL istemcisine ulaşılamadı") from e
        data = None
        if r.content:
            try:
                data = r.json()
            except Exception:
                data = r.text
        return r.status_code, data

    def get(self, path):
        try:
            st, d = self.req("GET", path, timeout=4)
        except LcuError:
            return None
        return d if st < 300 else None

    def must(self, method, path, body=None):
        st, d = self.req(method, path, body)
        if st >= 300:
            msg = d.get("message") if isinstance(d, dict) else str(d)
            raise LcuError(msg or f"Hata {st}")
        return d


# ----------------------------------------------------------------- ana program

class Agent:
    def __init__(self, cfg, relay):
        self.cfg = cfg
        self.relay = relay.rstrip("/")
        self.lcu = LCU()
        self.lcu_ok = False
        self.lcu_ws = None
        self.relay_ws = None
        self.relay_ok = False
        self.phones = 0
        self.send_lock = threading.Lock()
        self.refresh_evt = threading.Event()
        self.pool = ThreadPoolExecutor(4)
        self.last_state = None
        self.static = None
        self.static_try = 0.0
        self.me = None
        self.phase = None
        self.pick_cache = {"key": None, "pickable": [], "bannable": []}
        self.cs_game_mode = None
        self.status = {}

    # --- durum yazdırma
    def set_status(self, name, value):
        if self.status.get(name) != value:
            self.status[name] = value
            log(f"{name}: {value}")

    def trigger(self):
        self.refresh_evt.set()

    # --- LCU döngüsü
    def lcu_loop(self):
        while True:
            try:
                if self.lcu.connect():
                    self.lcu_ok = True
                    self.set_status("LoL", "bağlı")
                    self.load_static()
                    self.send_static()
                    self.trigger()
                    self.run_lcu_ws()  # bağlantı kopana kadar bekler
                    # websocket kapandıysa istemci gerçekten kapandı mı bak
                    if self.lcu.get("/lol-gameflow/v1/gameflow-phase") is not None:
                        time.sleep(1)
                        continue
                if self.lcu_ok or "LoL" not in self.status:
                    self.lcu_ok = False
                    self.me = None
                    self.set_status("LoL", "kapalı (açılması bekleniyor)")
                    self.trigger()
            except Exception:
                traceback.print_exc()
            time.sleep(3)

    def run_lcu_ws(self):
        auth = base64.b64encode(f"riot:{self.lcu.token}".encode()).decode()

        def on_open(ws):
            for ev in LCU_EVENTS:
                ws.send(json.dumps([5, ev]))

        def on_message(ws, msg):
            self.trigger()

        ws = websocket.WebSocketApp(
            f"wss://127.0.0.1:{self.lcu.port}/",
            header=[f"Authorization: Basic {auth}"],
            subprotocols=["wamp"],
            on_open=on_open,
            on_message=on_message,
        )
        self.lcu_ws = ws
        ws.run_forever(sslopt={"cert_reqs": ssl.CERT_NONE, "check_hostname": False}, ping_interval=0)
        self.lcu_ws = None

    def load_static(self):
        L = self.lcu
        champs = L.get("/lol-game-data/assets/v1/champion-summary.json") or []
        spells = L.get("/lol-game-data/assets/v1/summoner-spells.json") or []
        queues = L.get("/lol-game-queues/v1/queues") or []
        qs = []
        for q in queues:
            name = q.get("description") or q.get("shortName") or ""
            mode = q.get("gameMode", "")
            if (q.get("queueAvailability") == "Available" and q.get("category") in ("PvP", "VersusAi")
                    and name and not mode.startswith("TUTORIAL") and q["id"] not in (700, 720, 740, 741)):
                qs.append([q["id"], name, mode, q.get("category"), bool(q.get("isRanked"))])
        self.static = {
            "t": "static",
            "champs": sorted([[c["id"], c["name"], c.get("alias", ""), c.get("roles") or []]
                              for c in champs if 0 < c["id"] < 10000],
                             key=lambda c: c[1]),
            "spells": [[s["id"], s["name"], s["iconPath"], s.get("gameModes", [])] for s in spells if s.get("name")],
            "queues": qs,
        }
        self.refresh_me()

    def refresh_me(self):
        s = self.lcu.get("/lol-summoner/v1/current-summoner")
        if isinstance(s, dict) and s.get("puuid"):
            self.me = {
                "name": s.get("gameName") or s.get("displayName") or "",
                "tag": s.get("tagLine", ""),
                "icon": s.get("profileIconId"),
                "level": s.get("summonerLevel"),
                "puuid": s.get("puuid"),
            }

    # --- durum oluşturma
    def build_state(self):
        st = {"lcu": self.lcu_ok, "autoAccept": self.cfg.get("autoAccept", False), "v": VERSION}
        if not self.lcu_ok:
            st["phase"] = "Closed"
            return st
        L = self.lcu
        if not self.me:
            self.refresh_me()
        st["me"] = {k: v for k, v in (self.me or {}).items() if k != "puuid"}
        phase = L.get("/lol-gameflow/v1/gameflow-phase")
        st["phase"] = phase if isinstance(phase, str) else "Loading"

        inv = L.get("/lol-lobby/v2/received-invitations") or []
        st["invites"] = [
            {"id": i.get("invitationId"),
             "from": i.get("fromSummonerName") or i.get("fromGameName") or "Bir arkadaşın",
             "queueId": (i.get("gameConfig") or {}).get("queueId")}
            for i in inv if i.get("state") == "Pending"
        ]

        if st["phase"] in ("Lobby", "Matchmaking", "ReadyCheck"):
            lob = L.get("/lol-lobby/v2/lobby")
            if isinstance(lob, dict):
                st["lobby"] = self.lobby_view(lob)

        if st["phase"] in ("Matchmaking", "ReadyCheck"):
            s = L.get("/lol-matchmaking/v1/search")
            if isinstance(s, dict):
                rc = s.get("readyCheck") or {}
                pen = 0
                for e in s.get("errors") or []:
                    pen = max(pen, e.get("penaltyTimeRemaining") or 0)
                st["search"] = {
                    "state": s.get("searchState"),
                    "time": s.get("timeInQueue"),
                    "est": s.get("estimatedQueueTime"),
                    "penalty": pen,
                    "rc": {"state": rc.get("state"), "response": rc.get("playerResponse"), "timer": rc.get("timer")},
                }

        if st["phase"] == "ChampSelect":
            cs = self.cs_view()
            if cs:
                st["cs"] = cs
            pages = L.get("/lol-perks/v1/pages") or []
            st["pages"] = [{"id": p["id"], "name": p.get("name", ""), "current": p.get("current", False),
                            "editable": p.get("isEditable", False)}
                           for p in pages if p.get("isValid", True) and not p.get("isTemporary")]
        else:
            self.cs_game_mode = None
        return st

    def name_of(self, puuid, fallback=""):
        """Oyuncu adını puuid'den çözer (istemci artık lobide ad göndermiyor)."""
        if fallback:
            return fallback
        if not puuid:
            return ""
        cache = self.__dict__.setdefault("_names", {})
        if puuid not in cache:
            s = self.lcu.get(f"/lol-summoner/v2/summoners/puuid/{puuid}")
            cache[puuid] = (s.get("gameName") or s.get("displayName") or "") if isinstance(s, dict) else ""
        return cache[puuid]

    def lobby_view(self, lob):
        gc = lob.get("gameConfig") or {}
        local = lob.get("localMember") or {}
        members = []
        for m in lob.get("members") or []:
            members.append({
                "name": self.name_of(m.get("puuid"), m.get("gameName") or m.get("summonerName")) or "?",
                "leader": m.get("isLeader", False),
                "pos1": m.get("firstPositionPreference", ""),
                "pos2": m.get("secondPositionPreference", ""),
                "icon": m.get("summonerIconId"),
                "me": m.get("puuid") == local.get("puuid"),
            })
        return {
            "queueId": gc.get("queueId"),
            "gameMode": gc.get("gameMode"),
            "isCustom": gc.get("isCustom", False),
            "showPositions": gc.get("showPositionSelector", False),
            "maxSize": gc.get("maxLobbySize"),
            "canStart": lob.get("canStartActivity", False),
            "isLeader": local.get("isLeader", False),
            "pos1": local.get("firstPositionPreference", ""),
            "pos2": local.get("secondPositionPreference", ""),
            "members": members,
            "restrictions": [r.get("restrictionCode") for r in lob.get("restrictions") or []],
        }

    def cs_view(self):
        L = self.lcu
        s = L.get("/lol-champ-select/v1/session")
        if not isinstance(s, dict):
            return None
        me = s.get("localPlayerCellId")
        flat, mine, cur = find_turn(s)
        pick = next((a for a in mine if a.get("type") == "pick"), None)
        my_cells = {p.get("cellId") for p in s.get("myTeam") or []}

        if self.cs_game_mode is None:
            gs = L.get("/lol-gameflow/v1/session") or {}
            self.cs_game_mode = ((gs.get("map") or {}).get("gameMode")) or (
                (gs.get("gameData") or {}).get("queue") or {}).get("gameMode") or ""

        # hangi hücre hangi şampiyonu kilitledi / üzerinde duruyor
        locked, hover = {}, {}
        for a in flat:
            if a.get("type") != "pick" or not a.get("championId"):
                continue
            if a.get("completed"):
                locked[a["actorCellId"]] = a["championId"]
            elif a.get("isInProgress"):
                hover[a["actorCellId"]] = a["championId"]

        bans_my, bans_their = [], []
        for a in flat:
            if a.get("type") == "ban" and a.get("completed") and (a.get("championId") or 0) > 0:
                (bans_my if a.get("actorCellId") in my_cells else bans_their).append(a["championId"])
        b = s.get("bans") or {}
        bans_my = bans_my or [c for c in b.get("myTeamBans") or [] if c > 0]
        bans_their = bans_their or [c for c in b.get("theirTeamBans") or [] if c > 0]

        def player(p, mine_team):
            cell = p.get("cellId")
            champ = locked.get(cell) or hover.get(cell) or p.get("championId") or 0
            intent = 0
            if not champ and mine_team:
                intent = p.get("championPickIntent") or 0
            return {
                "cell": cell,
                "champ": champ,
                "intent": intent,
                "locked": cell in locked or (bool(p.get("championId")) and not flat),
                "pos": p.get("assignedPosition", ""),
                "me": cell == me,
                "name": self.name_of(p.get("puuid"), p.get("gameName")) if mine_team else "",
                "s1": p.get("spell1Id"),
                "s2": p.get("spell2Id"),
            }

        my_team = [player(p, True) for p in s.get("myTeam") or []]
        their_team = [player(p, False) for p in s.get("theirTeam") or []]
        me_p = next((p for p in my_team if p["me"]), {})

        key = (s.get("gameId"), cur.get("id") if cur else None)
        if self.pick_cache["key"] != key:
            self.pick_cache = {
                "key": key,
                "pickable": L.get("/lol-champ-select/v1/pickable-champion-ids") or [],
                "bannable": L.get("/lol-champ-select/v1/bannable-champion-ids") or [],
            }

        timer = s.get("timer") or {}
        return {
            "timer": timer.get("phase"),
            "left": timer.get("adjustedTimeLeftInPhase"),
            "total": timer.get("totalTimeInPhase"),
            "gameMode": self.cs_game_mode,
            "turn": {"id": cur["id"], "type": cur.get("type"), "champ": cur.get("championId") or 0} if cur else None,
            "pickActionId": pick["id"] if pick and not pick.get("completed") else None,
            "locked": bool(pick and pick.get("completed")) or (not pick and bool(me_p.get("champ"))),
            "myChamp": me_p.get("champ") or 0,
            "myPos": me_p.get("pos", ""),
            "s1": me_p.get("s1"),
            "s2": me_p.get("s2"),
            "myTeam": my_team,
            "theirTeam": their_team,
            "bansMy": bans_my,
            "bansTheir": bans_their,
            "benchEnabled": s.get("benchEnabled", False),
            "bench": [c.get("championId") for c in s.get("benchChampions") or []],
            "allowReroll": s.get("allowRerolling", False),
            "rerolls": s.get("rerollsRemaining", 0),
            "pickable": self.pick_cache["pickable"],
            "bannable": self.pick_cache["bannable"],
        }

    def state_loop(self):
        while True:
            fast = self.phase in ACTIVE_PHASES
            self.refresh_evt.wait(timeout=1.5 if fast else 4)
            self.refresh_evt.clear()
            time.sleep(0.12)  # olayları birleştir
            try:
                # LoL yeni açıldığında şampiyon listesi boş gelebilir: dolana kadar tekrar dene
                if self.lcu_ok and (not self.static or len(self.static.get("champs") or []) < 100)                         and time.time() - self.static_try > 5:
                    self.static_try = time.time()
                    self.load_static()
                    if len((self.static or {}).get("champs") or []) >= 100:
                        log(f"Şampiyon listesi yüklendi ({len(self.static['champs'])})")
                        self.send_static()
                st = self.build_state()
                prev = self.phase
                self.phase = st.get("phase")
                if prev != self.phase:
                    self.set_status("Oyun durumu", self.phase)
                self.auto_accept(st)
                self.send_state(st)
            except Exception:
                traceback.print_exc()

    def auto_accept(self, st):
        if not self.cfg.get("autoAccept") or st.get("phase") != "ReadyCheck":
            return
        rc = (st.get("search") or {}).get("rc") or {}
        if rc.get("state") == "InProgress" and rc.get("response") == "None":
            try:
                self.lcu.must("POST", "/lol-matchmaking/v1/ready-check/accept")
                log("Maç otomatik kabul edildi")
            except Exception as e:
                log(f"Otomatik kabul başarısız: {e}")

    # --- sunucuya gönderme
    def send(self, obj):
        with self.send_lock:
            ws = self.relay_ws
            if not ws or not self.relay_ok:
                return False
            try:
                ws.send(obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
                return True
            except Exception:
                return False

    def send_state(self, st, force=False):
        if self.phones <= 0 and not force:
            self.last_state = None
            return
        txt = json.dumps({"t": "state", "s": st}, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        if txt != self.last_state or force:
            if self.send(txt):
                self.last_state = txt

    def send_static(self):
        if self.static and self.phones > 0:
            self.send(self.static)

    # --- telefondan gelen komutlar
    def handle_cmd(self, msg):
        cid = msg.get("id")
        a, p = msg.get("a"), msg.get("p") or {}
        quiet = a in ("sync", "friends")
        try:
            data = self.run_cmd(a, p)
            if not quiet:
                log(f"komut {a} {json.dumps(p, ensure_ascii=False)} -> tamam", console=False)
            self.send({"t": "res", "id": cid, "ok": True, "data": data})
        except LcuError as e:
            log(f"komut {a} {json.dumps(p, ensure_ascii=False)} -> HATA: {e}")
            self.send({"t": "res", "id": cid, "ok": False, "error": str(e)})
        except Exception as e:
            log(f"komut {a} -> BEKLENMEYEN HATA: {e}\n{traceback.format_exc()}")
            self.send({"t": "res", "id": cid, "ok": False, "error": f"Beklenmeyen hata: {e}"})
        self.trigger()

    def run_cmd(self, a, p):
        L = self.lcu
        if a == "launch":
            exe = riot_client_exe()
            if not exe:
                raise LcuError("Riot Client bulunamadı")
            subprocess.Popen([exe, "--launch-product=league_of_legends", "--launch-patchline=live"],
                             creationflags=0x00000008 | NO_WINDOW, close_fds=True)
            log("LoL başlatılıyor (telefondan)")
            return True
        if a == "autoAccept":
            self.cfg["autoAccept"] = bool(p.get("on"))
            save_config(self.cfg)
            log(f"Otomatik kabul: {'açık' if self.cfg['autoAccept'] else 'kapalı'}")
            return True
        if a == "sync":
            self.send_static()
            self.send_state(self.build_state(), force=True)
            return True
        if not self.lcu_ok:
            raise LcuError("LoL kapalı")

        if a == "lobby":
            L.must("POST", "/lol-lobby/v2/lobby", {"queueId": int(p["queueId"])})
            return True
        if a == "leave":
            L.must("DELETE", "/lol-lobby/v2/lobby")
            return True
        if a == "positions":
            L.must("PUT", "/lol-lobby/v1/lobby/members/localMember/position-preferences",
                   {"firstPreference": p.get("pos1", "UNSELECTED"), "secondPreference": p.get("pos2", "UNSELECTED")})
            return True
        if a == "search":
            L.must("POST", "/lol-lobby/v2/lobby/matchmaking/search")
            return True
        if a == "cancel":
            L.must("DELETE", "/lol-lobby/v2/lobby/matchmaking/search")
            return True
        if a == "accept":
            L.must("POST", "/lol-matchmaking/v1/ready-check/accept")
            return True
        if a == "decline":
            L.must("POST", "/lol-matchmaking/v1/ready-check/decline")
            return True
        if a in ("hover", "lock"):
            return self.cmd_pick(a, int(p.get("champ") or 0), bool(p.get("skip")))
        if a == "spells":
            L.must("PATCH", "/lol-champ-select/v1/session/my-selection",
                   {"spell1Id": int(p["s1"]), "spell2Id": int(p["s2"])})
            return True
        if a == "page":
            L.must("PUT", "/lol-perks/v1/currentpage", int(p["id"]))
            return True
        if a == "recRunes":
            return self.cmd_rec_runes(int(p.get("champ") or 0), p.get("pos") or "")
        if a == "bench":
            L.must("POST", f"/lol-champ-select/v1/session/bench/swap/{int(p['champ'])}")
            return True
        if a == "reroll":
            L.must("POST", "/lol-champ-select/v1/session/my-selection/reroll")
            return True
        if a == "inviteAccept":
            L.must("POST", f"/lol-lobby/v2/received-invitations/{p['id']}/accept")
            return True
        if a == "inviteDecline":
            L.must("POST", f"/lol-lobby/v2/received-invitations/{p['id']}/decline")
            return True
        if a == "friends":
            fr = L.get("/lol-chat/v1/friends") or []
            out = []
            for f in fr:
                if f.get("product") != "league_of_legends" or f.get("availability") in (None, "offline", "mobile"):
                    continue
                out.append({"id": f.get("summonerId"), "name": f.get("gameName") or f.get("name") or "?",
                            "status": f.get("availability"), "icon": f.get("icon"),
                            "inGame": ((f.get("lol") or {}).get("gameStatus") or "") not in ("", "outOfGame")})
            out.sort(key=lambda x: (x["inGame"], x["name"].lower()))
            return out
        if a == "invite":
            L.must("POST", "/lol-lobby/v2/lobby/invitations", [{"toSummonerId": int(p["id"])}])
            return True
        if a == "playAgain":
            L.must("POST", "/lol-lobby/v2/play-again")
            return True
        raise LcuError(f"Bilinmeyen komut: {a}")

    def _session(self):
        s = self.lcu.get("/lol-champ-select/v1/session")
        if not isinstance(s, dict):
            raise LcuError("Şampiyon seçiminde değilsin")
        return s

    def _action_by_id(self, aid):
        try:
            _, mine, _ = find_turn(self._session())
        except LcuError:
            return None
        return next((x for x in mine if x.get("id") == aid), None)

    def _patch_action(self, act, champ, completed):
        body = {
            "id": act["id"],
            "actorCellId": act.get("actorCellId"),
            "championId": champ,
            "completed": completed,
            "isAllyAction": act.get("isAllyAction", True),
            "type": act.get("type"),
        }
        return self.lcu.req("PATCH", f"/lol-champ-select/v1/session/actions/{act['id']}", body)

    def cmd_pick(self, a, champ, skip=False):
        L = self.lcu
        _, mine, cur = find_turn(self._session())
        if a == "hover":
            act = cur or next((x for x in mine if x.get("type") == "pick" and not x.get("completed")), None)
            if not act:
                raise LcuError("Şu an seçim yapılamıyor")
            st, d = self._patch_action(act, champ, False)
            if st >= 300:
                st, d = L.req("PATCH", f"/lol-champ-select/v1/session/actions/{act['id']}", {"championId": champ})
            if st >= 300:
                raise LcuError((d or {}).get("message") if isinstance(d, dict) else f"Hata {st}")
            return True

        if not cur:
            raise LcuError("Sıra sende değil")
        kind = "Ban" if cur.get("type") == "ban" else "Seçim"
        champ = 0 if skip else (champ or cur.get("championId") or 0)
        if not champ and cur.get("type") == "pick":
            raise LcuError("Önce bir şampiyon seç")
        log(f"{kind} isteniyor: şampiyon={champ} eylem={cur.get('id')}")
        errors = []

        # 1. yol: eylemin tamamını "tamamlandı" olarak gönder
        st, d = self._patch_action(cur, champ, True)
        if st >= 300:
            errors.append(f"patch {st}: {d.get('message') if isinstance(d, dict) else d}")
        time.sleep(0.35)
        after = self._action_by_id(cur["id"])
        if after is None or after.get("completed"):
            log(f"{kind} kilitlendi (şampiyon {champ})")
            return True

        # 2. yol: önce üzerine gel, sonra /complete
        if champ:
            L.req("PATCH", f"/lol-champ-select/v1/session/actions/{cur['id']}", {"championId": champ})
            time.sleep(0.15)
        st, d = L.req("POST", f"/lol-champ-select/v1/session/actions/{cur['id']}/complete")
        if st >= 300:
            errors.append(f"complete {st}: {d.get('message') if isinstance(d, dict) else d}")
        time.sleep(0.35)
        after = self._action_by_id(cur["id"])
        if after is None or after.get("completed"):
            log(f"{kind} kilitlendi, yedek yolla (şampiyon {champ})")
            return True

        log(f"{kind} KİLİTLENEMEDİ şampiyon={champ} eylem={json.dumps(after, ensure_ascii=False)} hatalar={errors}")
        raise LcuError(f"{kind} yapılamadı: " + ("; ".join(errors) or "istemci kabul etmedi"))

    def cmd_rec_runes(self, champ, pos):
        L = self.lcu
        if not champ:
            raise LcuError("Önce bir şampiyon seç")
        mode = (self.cs_game_mode or "").upper()
        map_id = 12 if mode in ("ARAM", "KIWI") else 11
        positions = [pos.lower()] if pos else []
        positions += ["middle", "top", "bottom", "jungle", "utility"]
        rec = None
        for ps in positions:
            r = L.get(f"/lol-perks/v1/recommended-pages/champion/{champ}/position/{ps}/map/{map_id}")
            if r:
                rec = r[0]
                break
        if not rec:
            raise LcuError("Bu şampiyon için önerilen rün bulunamadı")
        names = {c[0]: c[1] for c in (self.static or {}).get("champs", [])}
        body = {
            "name": f"Kumanda: {names.get(champ, champ)}",
            "primaryStyleId": rec.get("primaryPerkStyleId"),
            "subStyleId": rec.get("secondaryPerkStyleId"),
            "selectedPerkIds": [x["id"] for x in rec.get("perks") or []],
            "current": True,
        }
        pages = L.get("/lol-perks/v1/pages") or []
        own = next((pg for pg in pages if str(pg.get("name", "")).startswith("Kumanda") and pg.get("isEditable")), None)
        if own:
            L.must("DELETE", f"/lol-perks/v1/pages/{own['id']}")
        st, d = L.req("POST", "/lol-perks/v1/pages", body)
        if st >= 300:
            raise LcuError("Rün sayfası açılamadı. Sayfa sınırın dolu olabilir, bir sayfanı sil.")
        return True

    # --- aracı sunucu bağlantısı
    def relay_loop(self):
        ws_url = self.relay.replace("https://", "wss://").replace("http://", "ws://")
        ws_url += f"/ws?role=pc&key={self.cfg['key']}"
        backoff = 1

        def on_open(ws):
            nonlocal backoff
            backoff = 1
            self.relay_ok = True
            self.set_status("Sunucu", "bağlı")

        def on_message(ws, msg):
            if msg == "pong":
                return
            try:
                m = json.loads(msg)
            except Exception:
                return
            t = m.get("t")
            if t == "phones":
                old = self.phones
                self.phones = int(m.get("n") or 0)
                self.set_status("Telefon", f"{self.phones} bağlı" if self.phones else "bağlı değil")
                if self.phones > old or m.get("join"):
                    self.last_state = None
                    self.pool.submit(self.send_static)
                    self.trigger()
            elif t == "cmd":
                self.pool.submit(self.handle_cmd, m)

        def on_close(ws, code, reason):
            self.relay_ok = False

        while True:
            ws = websocket.WebSocketApp(ws_url, on_open=on_open, on_message=on_message, on_close=on_close)
            self.relay_ws = ws
            try:
                ws.run_forever(ping_interval=0)
            except Exception:
                traceback.print_exc()
            self.relay_ok = False
            self.relay_ws = None
            self.phones = 0
            self.set_status("Sunucu", "bağlantı yok, tekrar deneniyor…")
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)

    def keepalive_loop(self):
        while True:
            time.sleep(25)
            if self.relay_ok:
                self.send("ping")

    def run(self):
        for fn in (self.lcu_loop, self.state_loop, self.relay_loop, self.keepalive_loop):
            threading.Thread(target=fn, daemon=True).start()
        while True:
            time.sleep(1)


# ----------------------------------------------------------------- eşleşme

def pair_link(relay, key):
    return f"{relay.rstrip('/')}/#k={key}"


def show_pairing(relay, key, open_page):
    link = pair_link(relay, key)
    qr = qrcode.QRCode(border=1, error_correction=qrcode.constants.ERROR_CORRECT_L)
    qr.add_data(link)
    qr.make(fit=True)
    print()
    print("  Telefonunun kamerasıyla bu kodu okut:")
    try:
        qr.print_ascii(invert=True)
    except Exception:
        pass
    print(f"  ya da bu linki telefonda aç:\n  {link}\n")

    img = qrcode.make(link, image_factory=qrcode.image.svg.SvgPathImage, box_size=12, border=2)
    svg = img.to_string(encoding="unicode")
    html = f"""<!doctype html><html lang="tr"><meta charset="utf-8"><title>LoL Kumanda - Eşleştir</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f17;color:#e8e6df;font:16px system-ui,sans-serif}}
.c{{text-align:center;max-width:520px;padding:24px}}.q{{background:#fff;padding:16px;border-radius:16px;display:inline-block}}
.q svg{{width:300px;height:300px;display:block}}h1{{font-size:26px;margin:0 0 8px;color:#e6c46a}}
p{{color:#a7adba;line-height:1.5}}code{{word-break:break-all;color:#e8e6df;font-size:13px}}</style>
<div class="c"><h1>LoL Kumanda</h1><p>iPhone kamerasıyla okut, açılan sayfada <b>Paylaş → Ana Ekrana Ekle</b> de.</p>
<div class="q">{svg}</div><p>Bu kod sadece senin bilgisayarını açar, kimseyle paylaşma.</p><code>{link}</code></div></html>"""
    path = os.path.join(CONFIG_DIR, "eslestir.html")
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)
    if open_page:
        try:
            os.startfile(path)
        except Exception:
            pass
    return path


def setup_console():
    if os.name == "nt":
        try:
            ctypes.windll.kernel32.SetConsoleOutputCP(65001)
            ctypes.windll.kernel32.SetConsoleTitleW("LoL Kumanda")
        except Exception:
            pass
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def main():
    setup_console()
    args = sys.argv[1:]
    relay = os.environ.get("KUMANDA_RELAY") or RELAY_URL
    if "--relay" in args:
        relay = args[args.index("--relay") + 1]
    cfg, first = load_config()
    if "--yeni-kod" in args:
        cfg["key"] = secrets.token_urlsafe(24)
        save_config(cfg)
        first = True
    if cfg.get("relay"):
        relay = cfg["relay"]
    if not relay:
        print("Sunucu adresi ayarlanmamış. --relay https://... ile çalıştır.")
        input("Kapatmak için Enter'a bas…")
        return

    print("=" * 52)
    print(f"  LoL Kumanda v{VERSION}")
    print("  Bu pencere açık kaldıkça telefondan kontrol edebilirsin.")
    print("  Simge durumuna küçültebilirsin, kapatma.")
    print("=" * 52)
    show_pairing(relay, cfg["key"], open_page=first or "--qr" in args)
    print("  Yeni telefon eklemek için: programı --qr ile aç ya da")
    print(f"  {os.path.join(CONFIG_DIR, 'eslestir.html')} dosyasını aç.")
    print("  Kodu değiştirmek (eski telefonları atmak) için: --yeni-kod")
    print("-" * 52)
    Agent(cfg, relay).run()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
