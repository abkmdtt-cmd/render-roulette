// ロシアンルーレット オンライン対戦 — human vs human version of
// 「マルとロシアンルーレット」. Same cosmic cafe, same rules; the
// server owns the state and this client renders the per-player
// projection it is given (own hand and peek results only), polling
// about once a second while in a room.

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Envelope } from "./api";
import cafeBg from "./assets/cafe-bg.webp";
import coffeeImg from "./assets/items/coffee.webp";
import melonSodaImg from "./assets/items/melon-soda.webp";
import parfaitImg from "./assets/items/parfait.webp";
import teaImg from "./assets/items/tea.webp";
import orangeJuiceImg from "./assets/items/orange-juice.webp";
import puddingImg from "./assets/items/pudding.webp";
import coffeeHalfImg from "./assets/items/coffee-half.webp";
import coffeeEmptyImg from "./assets/items/coffee-empty.webp";
import melonSodaHalfImg from "./assets/items/melon-soda-half.webp";
import melonSodaEmptyImg from "./assets/items/melon-soda-empty.webp";
import parfaitHalfImg from "./assets/items/parfait-half.webp";
import parfaitEmptyImg from "./assets/items/parfait-empty.webp";
import teaHalfImg from "./assets/items/tea-half.webp";
import teaEmptyImg from "./assets/items/tea-empty.webp";
import orangeJuiceHalfImg from "./assets/items/orange-juice-half.webp";
import orangeJuiceEmptyImg from "./assets/items/orange-juice-empty.webp";
import puddingHalfImg from "./assets/items/pudding-half.webp";
import puddingEmptyImg from "./assets/items/pudding-empty.webp";
import bgmNormal from "./assets/famicom-horse-normal.mp3";
import bgmPinch from "./assets/famicom-horse-pinch.mp3";
import doorbellSrc from "./assets/doorbell.mp3";


type RoomState = NonNullable<Envelope["state"]>;
type CardType = RoomState["yourHand"][number];
type Cup = RoomState["cups"][number];
type CupLook = Cup["look"];

const POINTS_TO_WIN = 5;
const START_LIVES = 3;
// Host is magenta, guest is olive — the same pairing as the solo
// game (まと / マル), so peek eye-marks keep their meaning.
const PLAYER_COLORS = ["var(--host)", "var(--guest)"] as const;
const PLAYER_COLOR_HEX = ["#e0218a", "#93a856"] as const;

const LOOK_NAMES: Record<CupLook, string> = {
  coffee: "コーヒー",
  melonSoda: "メロンクリームソーダ",
  parfait: "パフェ",
  tea: "紅茶",
  orangeJuice: "オレンジジュース",
  pudding: "プリンアラモード",
};

const CARD_META: Record<CardType, { name: string; desc: string }> = {
  peek: { name: "のぞき見", desc: "相手に結果は内緒" },
  addSpicy: { name: "激辛追加", desc: "まろやか2品以上で1品を激辛に" },
  skip: { name: "おかわり", desc: "いただいた後もう1ターン" },
  shield: { name: "お水", desc: "このターンの一品だけ無効化" },
};

const LOG_TONE_COLORS: Record<RoomState["log"][number]["tone"], string> = {
  round: "var(--host)",
  card: "#e8b34b",
  safe: "#7fb069",
  spicy: "var(--spicy)",
  shield: "#7cc7e8",
  system: "var(--dim)",
};

// Presentation pacing, as in the solo game: result and round-end
// stages advance on their own after a readable interval (longer
// messages get longer), and a tap or 「次へ」 skips ahead. Both
// clients run the timer; the server's version guard lets exactly
// one of them advance each stage.
function autoStepDelayMs(kind: "reveal" | "roundEnd", message: string): number {
  const base = kind === "reveal" ? 2600 : 2400;
  return Math.min(6800, base + message.length * 45);
}
const REVEAL_STAGE_MS = [900, 500, 500] as const;
function revealStageDelayMs(stage: number, message: string): number {
  if (stage < REVEAL_STAGE_MS.length) return REVEAL_STAGE_MS[stage] ?? 500;
  const elapsed = REVEAL_STAGE_MS.reduce((a, b) => a + b, 0);
  return Math.max(1050, autoStepDelayMs("reveal", message) - elapsed);
}
const RESET_CLEAR_MS = 480;
const RESET_EMPTY_MS = 380;

// ---------- sound (synthesized, soft) ----------

let audioCtx: AudioContext | null = null;
function getCtx(): AudioContext | null {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => undefined);
    }
    return audioCtx;
  } catch {
    return null;
  }
}

function tone(freq: number, dur: number, type: OscillatorType, gain: number, delay = 0) {
  const ctx = getCtx();
  if (!ctx) return;
  try {
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur);
  } catch {
    // sound is decorative; ignore failures
  }
}

const sfx = {
  select: () => tone(660, 0.08, "sine", 0.05),
  yourTurn: () => {
    tone(784, 0.12, "sine", 0.045);
    tone(1046, 0.16, "sine", 0.04, 0.09);
  },
  card: () => {
    tone(880, 0.12, "sine", 0.05);
    tone(1320, 0.16, "sine", 0.04, 0.07);
  },
  safe: () => {
    tone(523, 0.18, "sine", 0.06);
    tone(784, 0.24, "sine", 0.06, 0.1);
  },
  spicy: () => {
    tone(196, 0.35, "sawtooth", 0.045);
    tone(147, 0.45, "sawtooth", 0.04, 0.08);
  },
  shield: () => tone(1046, 0.3, "triangle", 0.06),
  gulp: () => {
    tone(392, 0.1, "sine", 0.035);
    tone(294, 0.14, "sine", 0.03, 0.07);
  },
  vanish: () => {
    tone(523, 0.16, "triangle", 0.035);
    tone(349, 0.2, "triangle", 0.032, 0.09);
    tone(220, 0.3, "sine", 0.03, 0.18);
  },
  win: () => {
    tone(523, 0.2, "sine", 0.06);
    tone(659, 0.2, "sine", 0.06, 0.14);
    tone(784, 0.34, "sine", 0.07, 0.28);
  },
};

// ---------- BGM (the solo game's two famicom-style tracks) ----------

type BgmMode = "normal" | "pinch";

interface BgmTrack {
  audio: HTMLAudioElement;
  level: number;
}

interface BgmEngine {
  enabled: boolean;
  suspended: boolean;
  ducked: boolean;
  mode: BgmMode;
  tracks: Record<BgmMode, BgmTrack> | null;
  fadeTimer: ReturnType<typeof setInterval> | null;
}

const BGM_VOLUME = 0.28;
const BGM_DUCK_VOLUME = 0.12;

const bgm: BgmEngine = {
  enabled: false,
  suspended: false,
  ducked: false,
  mode: "normal",
  tracks: null,
  fadeTimer: null,
};

function ensureBgmTracks(): Record<BgmMode, BgmTrack> {
  if (bgm.tracks) return bgm.tracks;
  const make = (src: string): BgmTrack => {
    const audio = new Audio(src);
    audio.loop = true;
    audio.preload = "auto";
    audio.volume = 0;
    return { audio, level: 0 };
  };
  bgm.tracks = { normal: make(bgmNormal), pinch: make(bgmPinch) };
  return bgm.tracks;
}

function bgmTargetLevel(mode: BgmMode): number {
  if (!bgm.enabled || bgm.suspended || mode !== bgm.mode) return 0;
  return bgm.ducked ? BGM_DUCK_VOLUME : BGM_VOLUME;
}

function fadeBgmStep() {
  const tracks = bgm.tracks;
  if (!tracks) return;
  let settled = true;
  (Object.keys(tracks) as BgmMode[]).forEach((mode) => {
    const track = tracks[mode];
    const target = bgmTargetLevel(mode);
    if (Math.abs(track.level - target) < 0.004) {
      track.level = target;
    } else {
      track.level += (target - track.level) * 0.14;
      settled = false;
    }
    track.audio.volume = Math.min(1, Math.max(0, track.level));
    if (target === 0 && track.level === 0 && !track.audio.paused) {
      track.audio.pause();
    }
  });
  if (settled && bgm.fadeTimer !== null) {
    clearInterval(bgm.fadeTimer);
    bgm.fadeTimer = null;
  }
}

function applyBgmLevels() {
  if (!bgm.tracks) return;
  const active = bgm.tracks[bgm.mode];
  if (bgm.enabled && !bgm.suspended && active.audio.paused) {
    void active.audio.play().catch(() => undefined);
  }
  if (bgm.fadeTimer === null) {
    bgm.fadeTimer = setInterval(fadeBgmStep, 30);
  }
  fadeBgmStep();
}

function setBgmDuck(ducked: boolean) {
  bgm.ducked = ducked;
  applyBgmLevels();
}

function startBgm() {
  ensureBgmTracks();
  bgm.enabled = true;
  applyBgmLevels();
}

function stopBgm() {
  bgm.enabled = false;
  applyBgmLevels();
}

function suspendBgm() {
  bgm.suspended = true;
  applyBgmLevels();
}

function resumeBgm() {
  if (!bgm.suspended) return;
  bgm.suspended = false;
  applyBgmLevels();
}

// Pinch version while your own hearts are down to one; the switch
// keeps the musical position so the riff carries over.
function setBgmMode(mode: BgmMode) {
  if (bgm.mode === mode) return;
  const previous = bgm.mode;
  bgm.mode = mode;
  const tracks = bgm.tracks;
  if (tracks) {
    const from = tracks[previous].audio;
    const to = tracks[mode].audio;
    if (
      Number.isFinite(from.duration) &&
      from.duration > 0 &&
      Number.isFinite(to.duration) &&
      to.duration > 0
    ) {
      try {
        to.currentTime = ((from.currentTime / from.duration) * to.duration) % to.duration;
      } catch {
        // Seeking before metadata loads is best-effort only.
      }
    }
  }
  applyBgmLevels();
}

function playDoorbell() {
  try {
    const audio = new Audio(doorbellSrc);
    audio.volume = 0.9;
    void audio.play().catch(() => undefined);
  } catch {
    // sound is decorative; ignore failures
  }
}

// ---------- session ----------

interface Session {
  code: string;
  token: string;
}

const SESSION_KEY = "roulette-online-session";
const NAME_KEY = "roulette-online-name";

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Session>;
    if (typeof parsed.code === "string" && typeof parsed.token === "string") {
      return { code: parsed.code, token: parsed.token };
    }
  } catch {
    // ignore
  }
  return null;
}

function loadToggle(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

// ---------- app ----------

export function App() {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [nameInput, setNameInput] = useState<string>(() => {
    try {
      return localStorage.getItem(NAME_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [codeInput, setCodeInput] = useState("");
  const [notice, setNotice] = useState("");
  const [showRules, setShowRules] = useState(false);
  const [selectedCup, setSelectedCup] = useState<number | null>(null);
  const [peekMode, setPeekMode] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [copied, setCopied] = useState(false);
  const [soundOn, setSoundOn] = useState<boolean>(() => loadToggle("roulette-online-sound"));
  const [bgmOn, setBgmOn] = useState<boolean>(() => loadToggle("roulette-online-bgm"));

  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const bgmOnRef = useRef(bgmOn);
  bgmOnRef.current = bgmOn;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const gesturedRef = useRef(false);
  const logScrollRef = useRef<HTMLDivElement | null>(null);
  const logStickRef = useRef(true);

  const play = useCallback((fn: () => void) => {
    if (soundRef.current) fn();
  }, []);

  // Preload half/empty sprites so the drink animation never flickers.
  useEffect(() => {
    for (const src of [
      coffeeHalfImg, coffeeEmptyImg, melonSodaHalfImg, melonSodaEmptyImg,
      parfaitHalfImg, parfaitEmptyImg, teaHalfImg, teaEmptyImg,
      orangeJuiceHalfImg, orangeJuiceEmptyImg, puddingHalfImg, puddingEmptyImg,
    ]) {
      const img = new Image();
      img.src = src;
    }
  }, []);

  const roomQuery = useQuery({
    queryKey: ["room", session?.code ?? "", session?.token ?? ""],
    queryFn: () =>
      api.getState({ code: session?.code ?? "", token: session?.token ?? "" }),
    enabled: session !== null,
    refetchInterval: 1000,
    retry: false,
  });
  const envelope = roomQuery.data;
  const state: RoomState | null = envelope?.ok ? envelope.state : null;

  // A stored session whose room is gone (or whose token no longer
  // matches) falls back to the lobby with a word about it.
  useEffect(() => {
    if (session && envelope && !envelope.ok) {
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        // ignore
      }
      setSession(null);
      setNotice("前の部屋には戻れなかったよ。新しい部屋を作るか、コードで入ってね。");
    }
  }, [session, envelope]);

  const applyEnvelope = useCallback(
    (env: Envelope, sess: Session) => {
      queryClient.setQueryData(["room", sess.code, sess.token], env);
    },
    [queryClient],
  );

  const enterRoom = useCallback(
    (env: Envelope) => {
      if (!env.ok || !env.code || !env.token) {
        setNotice(env.error ?? "入室できなかったよ。もう一度試してね。");
        return;
      }
      const sess = { code: env.code, token: env.token };
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
        localStorage.setItem(NAME_KEY, nameInput.trim());
      } catch {
        // ignore
      }
      gesturedRef.current = true;
      if (soundRef.current) playDoorbell();
      if (bgmOnRef.current) {
        startBgm();
        if (soundRef.current) {
          setBgmDuck(true);
          window.setTimeout(() => setBgmDuck(false), 1900);
        }
      }
      setNotice("");
      setSession(sess);
      applyEnvelope(env, sess);
    },
    [applyEnvelope, nameInput],
  );

  const createRoom = useMutation({
    mutationFn: () => api.createRoom({ name: nameInput.trim() }),
    onSuccess: enterRoom,
    onError: () => setNotice("部屋を作れなかったよ。通信を確認してもう一度試してね。"),
  });

  const joinRoom = useMutation({
    mutationFn: () => api.joinRoom({ code: codeInput.trim().toUpperCase(), name: nameInput.trim() }),
    onSuccess: enterRoom,
    onError: () => setNotice("入室できなかったよ。通信を確認してもう一度試してね。"),
  });

  const act = useMutation({
    mutationFn: async (
      action:
        | { kind: "playCard"; card: CardType; cupId?: number }
        | { kind: "drink"; cupId: number; drinker: "self" | "opponent" }
        | { kind: "advance"; expectedVersion: number }
        | { kind: "rematch" },
    ): Promise<Envelope> => {
      const sess = sessionRef.current;
      if (!sess) throw new Error("no session");
      if (action.kind === "playCard") {
        return api.playCard({ ...sess, card: action.card, cupId: action.cupId });
      }
      if (action.kind === "drink") {
        return api.drink({ ...sess, cupId: action.cupId, drinker: action.drinker });
      }
      if (action.kind === "advance") {
        return api.advance({ ...sess, expectedVersion: action.expectedVersion });
      }
      return api.rematch({ ...sess });
    },
    onSuccess: (env) => {
      const sess = sessionRef.current;
      if (sess && env.state) applyEnvelope(env, sess);
      if (!env.ok && env.error) setNotice(env.error);
      else setNotice("");
    },
    onError: () => setNotice("通信に失敗したよ。もう一度試してね。"),
  });
  const actRef = useRef(act.mutate);
  actRef.current = act.mutate;

  const leaveRoom = useMutation({
    mutationFn: async (): Promise<Envelope> => {
      const sess = sessionRef.current;
      if (!sess) throw new Error("no session");
      return api.leaveRoom({ ...sess });
    },
    onSuccess: () => {
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        // ignore
      }
      setSession(null);
      setConfirmLeave(false);
      setSelectedCup(null);
      setPeekMode(false);
      setNotice("");
      stopBgm();
    },
    onError: () => setNotice("退店できなかったよ。もう一度試してね。"),
  });

  const you = state?.you ?? 0;
  const opp = you === 0 ? 1 : 0;
  const me = state?.players[you];
  const opponent = state?.players[opp];
  const isMyTurn = state?.phase === "play" && state.turn === you;
  const isAutoPhase = state?.phase === "reveal" || state?.phase === "roundEnd";

  // Selection only lives on your own screen; clear it whenever the
  // turn or phase moves on.
  useEffect(() => {
    if (!isMyTurn) {
      setSelectedCup(null);
      setPeekMode(false);
    }
  }, [isMyTurn, state?.round]);

  // Log follows the newest line unless scrolled up to reread.
  useEffect(() => {
    const el = logScrollRef.current;
    if (el && logStickRef.current) el.scrollTop = el.scrollHeight;
  }, [state?.log.length, state?.phase]);

  // Sounds for state changes, whoever caused them: card/drink
  // results, stage steps, the match ending, your turn arriving.
  const prevSoundRef = useRef<{
    version: number;
    revealStage: number;
    resetStage: number;
    turn: number;
    phase: string;
  } | null>(null);
  useEffect(() => {
    if (!state) {
      prevSoundRef.current = null;
      return;
    }
    const prev = prevSoundRef.current;
    prevSoundRef.current = {
      version: state.version,
      revealStage: state.revealStage,
      resetStage: state.resetStage,
      turn: state.turn,
      phase: state.phase,
    };
    if (!prev || prev.version === state.version) return;
    if (state.lastEvent === "card" || state.lastEvent === "round") play(sfx.card);
    else if (state.lastEvent === "safe") play(sfx.safe);
    else if (state.lastEvent === "spicy") play(sfx.spicy);
    else if (state.lastEvent === "shield") play(sfx.shield);
    else if (state.lastEvent === "win") play(sfx.win);
    else if (state.lastEvent === "join") {
      if (soundRef.current) playDoorbell();
    } else if (state.phase === "reveal" && state.revealStage > prev.revealStage) {
      play(state.revealStage >= 3 ? sfx.vanish : sfx.gulp);
    } else if (state.phase === "roundEnd" && state.resetStage > prev.resetStage) {
      if (state.resetStage === 1) play(sfx.vanish);
    }
    if (
      state.phase === "play" &&
      state.turn === state.you &&
      (prev.turn !== state.you || prev.phase !== "play")
    ) {
      play(sfx.yourTurn);
    }
  }, [state, play]);

  // BGM: pinch version at one heart, quiet on the victory screen.
  useEffect(() => {
    if (state) setBgmMode(me && me.lives === 1 ? "pinch" : "normal");
  }, [state, me]);
  useEffect(() => {
    if (!state) return;
    if (state.phase === "matchEnd") suspendBgm();
    else resumeBgm();
  }, [state?.phase, state]);
  useEffect(() => {
    if (bgmOn && gesturedRef.current && sessionRef.current) startBgm();
    if (!bgmOn) stopBgm();
  }, [bgmOn]);
  useEffect(() => {
    const kick = () => {
      if (!sessionRef.current) return;
      gesturedRef.current = true;
      if (bgmOnRef.current) startBgm();
    };
    window.addEventListener("pointerdown", kick);
    window.addEventListener("keydown", kick);
    return () => {
      window.removeEventListener("pointerdown", kick);
      window.removeEventListener("keydown", kick);
    };
  }, []);
  useEffect(
    () => () => {
      stopBgm();
    },
    [],
  );

  // Auto-advance reveal / round-end stages. Both clients run this;
  // the server's version guard admits exactly one advance per stage.
  const phase = state?.phase;
  const revealStage = state?.revealStage ?? 0;
  const resetStage = state?.resetStage ?? 0;
  const version = state?.version ?? 0;
  const message = state?.message ?? "";
  useEffect(() => {
    if (showRules || !session) return;
    let delay: number | null = null;
    if (phase === "reveal") {
      delay = revealStageDelayMs(revealStage, message);
    } else if (phase === "roundEnd") {
      delay =
        resetStage === 0
          ? Math.max(1400, autoStepDelayMs("roundEnd", message) - RESET_CLEAR_MS - RESET_EMPTY_MS)
          : resetStage === 1
            ? RESET_CLEAR_MS
            : RESET_EMPTY_MS;
    }
    if (delay === null) return;
    const t = setTimeout(
      () => actRef.current({ kind: "advance", expectedVersion: version }),
      delay,
    );
    return () => clearTimeout(t);
  }, [phase, revealStage, resetStage, version, message, showRules, session]);

  const advanceNow = () => {
    if (state && isAutoPhase) {
      act.mutate({ kind: "advance", expectedVersion: state.version });
    }
  };

  const onScreenTap = (e: { target: EventTarget | null }) => {
    if (!isAutoPhase || showRules) return;
    const el = e.target instanceof HTMLElement ? e.target : null;
    if (!el) return;
    if (el.closest("[data-no-advance]")) return;
    const button = el.closest("button");
    if (button && !button.disabled) return;
    if (el.closest('a, input, select, textarea, [role="dialog"]')) return;
    advanceNow();
  };

  const onCupTap = (cup: Cup) => {
    if (!isMyTurn || cup.state !== "full") return;
    if (peekMode) {
      setPeekMode(false);
      act.mutate({ kind: "playCard", card: "peek", cupId: cup.id });
      return;
    }
    play(sfx.select);
    setSelectedCup((prev) => (prev === cup.id ? null : cup.id));
  };

  const onCard = (card: CardType) => {
    if (!state || !isMyTurn || state.cardPlayedThisTurn) return;
    if (card === "peek") {
      play(sfx.select);
      setPeekMode((prev) => !prev);
      setSelectedCup(null);
      return;
    }
    if (card === "shield" && me?.shield) return;
    if (card === "addSpicy" && state.fullCount - state.spicyLeft < 2) return;
    act.mutate({ kind: "playCard", card });
  };

  const onDrink = (drinker: "self" | "opponent") => {
    if (!isMyTurn || selectedCup === null) return;
    const cupId = selectedCup;
    setSelectedCup(null);
    act.mutate({ kind: "drink", cupId, drinker });
  };

  const persistToggle = (key: string, setter: Dispatch<SetStateAction<boolean>>) => {
    setter((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(key, next ? "on" : "off");
      } catch {
        // ignore
      }
      return next;
    });
  };
  const toggleSound = () => persistToggle("roulette-online-sound", setSoundOn);
  const toggleBgm = () => persistToggle("roulette-online-bgm", setBgmOn);

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setNotice(`部屋コードは ${code} だよ。`);
    }
  };

  const audioToggles = (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={toggleBgm}
        aria-label={bgmOn ? "BGMをオフにする" : "BGMをオンにする"}
        aria-pressed={bgmOn}
        className={`rounded-full border px-2.5 py-1.5 text-xs font-bold ${
          bgmOn
            ? "border-[var(--guest)] bg-[#2a335f]"
            : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
        }`}
      >
        ♪ BGM {bgmOn ? "オン" : "オフ"}
      </button>
      <button
        type="button"
        onClick={toggleSound}
        aria-label={soundOn ? "効果音をオフにする" : "効果音をオンにする"}
        aria-pressed={soundOn}
        className={`rounded-full border px-2.5 py-1.5 text-xs font-bold ${
          soundOn
            ? "border-[var(--guest)] bg-[#2a335f]"
            : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
        }`}
      >
        効果音 {soundOn ? "オン" : "オフ"}
      </button>
    </div>
  );

  const rulesDialog = showRules && (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="ルール"
      onClick={() => setShowRules(false)}
    >
      <div
        className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 pb-8"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-black">ルール</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed">
          <li>オンライン対戦。部屋を作ってコードを相手に伝えるか、相手のコードで入ってね。2人揃ったら対戦開始。部屋を作った人がマゼンタ、入った人がオリーブグリーンだよ。</li>
          <li>毎ラウンド6品。コーヒーやメロンクリームソーダ、パフェなど見た目はラウンドごとにランダムで、激辛かどうかとは無関係。うち1〜2品が激辛で、残りの品数と激辛の数は常に見えるよ。</li>
          <li>自分の番に品を1つ選び、自分でいただくか相手にどうぞするか決める。いただき終わった品は半分になって、空になって、そのままスーっと消えるよ。</li>
          <li>まろやかなら、自分でいただいた場合はいただいた人が1ポイント、相手にどうぞした場合はいただいた相手が2ポイント。相手にどうぞするのは、激辛を当てれば相手のライフを削れるけど、まろやかだと相手に2ポイント渡すリスクがある。激辛ならいただいた人のライフが1減る（両者ライフ3）。</li>
          <li>{POINTS_TO_WIN}ポイント先取、または相手のライフを0にしたら勝ち。</li>
          <li>激辛が全部出るか、まろやかが尽きたらラウンド終了。まろやかが尽きたときは、残った激辛は店員さんに下げてもらうよ。新しい6品で、カードも1枚ずつ補充（手札と重ならない種類が来るよ）。</li>
          <li>開幕激辛：そのラウンドで最初に選ばれた1品が激辛だったら、いただいた人が「おかわり」カードを1枚もらえる。ライフは通常通り減り、お水で無効化された場合ももらえる。</li>
          <li>最初に配られる2枚は、両者とも必ず違う種類。トリックカードは1ターンに1枚まで。のぞき見／激辛追加（残っているまろやかな1品がランダムに激辛に変わる。どれかは分からない。まろやかが2品以上残っているときだけ使えて、最後のまろやか1品は変えられない）／おかわり（いただいた後もう1ターン）／お水（使ったターンに自分でいただく一品だけ激辛を無効化。相手にどうぞした場合やまろやかだった場合もそこで終わり）。</li>
          <li>のぞき見の結果は本人だけが知る。覗いた品には本人の色の目の目印が付き、両者が同じ品を覗いたら両方並ぶ。目印では激辛かどうかは分からない。激辛追加を使うと、それまでののぞき見の結果は当てにならなくなり、目印も消える。相手の手札の中身は見えず、枚数だけ分かるよ。</li>
          <li>対戦が終わったら、両者が「もう一回」を押すと再戦できるよ。先手は交代する。対戦の途中で退店すると、その時点で相手の勝ちになるよ。</li>
          <li>結果表示は自動で進むよ。待ちきれないときは画面タップか「次へ」ボタンで早送りできる。BGMは自分のハートがあと1つになるとピンチ版に切り替わるよ。</li>
        </ul>
        <button
          type="button"
          onClick={() => setShowRules(false)}
          className="mt-4 w-full rounded-full bg-[var(--host)] py-3 text-base font-black text-white"
        >
          わかった
        </button>
      </div>
    </div>
  );

  // ----- lobby -----
  if (!session) {
    const joining = joinRoom.isPending;
    const creating = createRoom.isPending;
    return (
      <div className="min-h-screen text-[var(--text)]">
        <main className="mx-auto w-full max-w-md px-4 pb-8">
          <section aria-label="宇宙喫茶" className="cafe-scene relative mx-auto mt-2 w-full">
            <img
              src={cafeBg}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="block aspect-[1400/900] w-full select-none rounded-[1.6rem] border border-[#2c3358] object-cover object-top"
            />
            <div className="pointer-events-none absolute right-[3%] top-[5%] z-30 w-[62%]">
              <div className="cafe-bubble relative min-h-[4.75rem] w-full px-3.5 py-2.5">
                <p className="text-[13.5px] font-bold leading-snug text-[#232946]" role="status">
                  いらっしゃい。オンライン対戦だね。部屋を作るか、コードで入ってね。ちぇすと！
                </p>
              </div>
            </div>
          </section>

          <div className="mt-4">
            <label htmlFor="player-name" className="text-xs font-bold text-[var(--dim)]">
              名前（空欄でもOK）
            </label>
            <input
              maxLength={10}
              id="player-name"
              aria-label="名前"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="プレイヤー"
              className="mt-1 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base font-bold text-[var(--text)] placeholder:text-[var(--dim)]"
            />
          </div>

          <button
            type="button"
            disabled={creating || joining}
            onClick={() => createRoom.mutate()}
            className="mt-3 w-full rounded-2xl bg-[var(--host)] px-4 py-3.5 text-base font-black text-white disabled:opacity-40"
          >
            {creating ? "部屋を作ってる…" : "部屋を作る"}
          </button>
          <p className="mt-1.5 text-center text-[11px] font-bold text-[var(--dim)]">
            部屋コードが出るので、相手に伝えてね
          </p>

          <div className="my-4 flex items-center gap-3" aria-hidden="true">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="text-xs font-bold text-[var(--dim)]">または</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>

          <label htmlFor="room-code" className="text-xs font-bold text-[var(--dim)]">
            部屋コード（6文字）
          </label>
          <div className="mt-1 flex gap-2">
            <input
              maxLength={6} autoComplete="off"
              id="room-code"
              aria-label="部屋コード"
              value={codeInput}
              onChange={(e) =>
                setCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))
              }
              placeholder="ABC123"
              autoCapitalize="characters"
              autoCorrect="off"
              className="min-w-0 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-center text-lg font-black tracking-[0.3em] text-[var(--text)] placeholder:text-[var(--dim)]"
            />
            <button
              type="button"
              disabled={creating || joining || codeInput.trim().length !== 6}
              onClick={() => joinRoom.mutate()}
              className="shrink-0 rounded-2xl bg-[var(--guest)] px-5 py-3 text-base font-black text-[#141a33] disabled:opacity-40"
            >
              {joining ? "入室中…" : "コードで入る"}
            </button>
          </div>

          {notice && (
            <p role="status" className="mt-3 rounded-2xl border border-[#7a3a2e] bg-[#3a1f24] px-4 py-2.5 text-sm font-bold text-[#ffb3a3]">
              {notice}
            </p>
          )}

          <div className="mt-5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowRules(true)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold"
            >
              ルール
            </button>
            {audioToggles}
          </div>
          <p className="mt-4 text-center text-[11px] leading-relaxed text-[var(--dim)]">
            6品中1〜2品が激辛。自分でいただくか、相手にどうぞするか。
            {POINTS_TO_WIN}ポイント先取か、相手のライフを0にしたら勝ち。
          </p>
        </main>
        {rulesDialog}
      </div>
    );
  }

  // ----- connecting -----
  if (!state) {
    return (
      <div className="min-h-screen text-[var(--text)]">
        <main className="mx-auto flex w-full max-w-md flex-col items-center px-4 pb-8 pt-24 text-center">
          <p className="text-base font-black" role="status">
            宇宙喫茶に接続中
            <span aria-hidden="true" className="ml-1 inline-flex gap-0.5 align-middle">
              <span className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[#8a90b8]" />
              <span className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[#8a90b8]" />
              <span className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[#8a90b8]" />
            </span>
          </p>
          <p className="mt-2 text-sm text-[var(--dim)]">部屋コード {session.code}</p>
          <button
            type="button"
            onClick={() => leaveRoom.mutate()}
            className="mt-6 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-bold"
          >
            ロビーに戻る
          </button>
        </main>
      </div>
    );
  }

  const probability =
    state.fullCount > 0 ? Math.round((state.spicyLeft / state.fullCount) * 100) : 0;
  const selectedCupObj =
    selectedCup === null ? undefined : state.cups.find((c) => c.id === selectedCup);
  const selectedCupName = selectedCupObj ? LOOK_NAMES[selectedCupObj.look] : null;
  const myColor = PLAYER_COLORS[you] ?? "var(--host)";
  const oppName = opponent?.name ?? "相手";
  const winsText = `${state.players[0]?.name ?? "プレイヤー1"} ${state.matchWins[0] ?? 0}勝 − ${state.matchWins[1] ?? 0}勝 ${state.players[1]?.name ?? "プレイヤー2"}`;

  return (
    <div
      onClick={onScreenTap}
      className={`min-h-screen text-[var(--text)] ${
        state.phase === "reveal" && (state.lastSpicy || state.lastOpeningSpicy)
          ? "spicy-flash"
          : ""
      }`}
    >
      <main className="mx-auto w-full max-w-md px-4 pb-8">
        <section
          aria-label="宇宙喫茶のテーブル"
          className="cafe-scene relative mx-auto mt-2 w-full"
          style={{
            aspectRatio: "1400 / 1390",
            maxWidth: "min(448px, max(300px, calc((100dvh - 348px) * 1.007)))",
          }}
        >
          <img
            src={cafeBg}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="absolute inset-0 h-full w-full select-none rounded-[1.6rem] border border-[#2c3358] object-cover"
          />

          <div className="pointer-events-none absolute right-[2.5%] top-[3.5%] z-30 flex w-[64%] flex-col items-end gap-1.5">
            <div className="cafe-bubble relative min-h-[4.75rem] w-[89%] px-3.5 py-2.5">
              <p
                className="text-[13.5px] font-bold leading-snug text-[#232946]"
                role="status"
                aria-live="polite"
              >
                {state.message}
                {state.phase === "play" && !isMyTurn && (
                  <span aria-hidden="true" className="ml-1 inline-flex gap-0.5 align-middle">
                    <span className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[#8a90b8]" />
                    <span className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[#8a90b8]" />
                    <span className="thinking-dot inline-block h-1.5 w-1.5 rounded-full bg-[#8a90b8]" />
                  </span>
                )}
              </p>
            </div>

            {state.phase !== "waiting" && (
              <div
                className={`cafe-odds-sign flex flex-col items-center whitespace-nowrap px-2.5 py-1 transition-opacity duration-300 ${
                  state.phase === "roundEnd" && state.resetStage >= 1 ? "opacity-0" : ""
                }`}
                role="status"
                aria-hidden={state.phase === "roundEnd" && state.resetStage >= 1}
                aria-label={`残り${state.fullCount}品、うち激辛${state.spicyLeft}品、激辛の確率${probability}%`}
              >
                <span className="text-[12px] font-bold leading-tight text-[#cfd6b8]">
                  残り {state.fullCount}品・激辛{" "}
                  <span className="text-[#ff8a7a]">{state.spicyLeft}品</span>
                </span>
                <span className="flex items-baseline gap-1.5">
                  <span
                    className="text-[20px] font-black leading-none tabular-nums"
                    style={{
                      color:
                        probability >= 50
                          ? "#ff6a5c"
                          : probability >= 34
                            ? "#f0a13c"
                            : "var(--cream)",
                    }}
                  >
                    {probability}%
                  </span>
                  <span className="text-[12px] font-bold leading-tight text-[#cfd6b8]">
                    激辛の確率
                  </span>
                </span>
              </div>
            )}
          </div>

          {opponent && (
            <div className="absolute left-[2%] top-[3%] z-30">
              <PlayerStatus
                name={opponent.name}
                colorIndex={opp}
                lives={opponent.lives}
                points={opponent.points}
                shield={opponent.shield}
                active={state.turn === opp && state.phase === "play"}
                handCount={opponent.handCount}
                variant="stack"
              />
            </div>
          )}

          {state.phase === "waiting" ? (
            <div className="absolute inset-x-0 bottom-[6%] z-40 flex flex-col items-center gap-2 px-4 text-center">
              <p className="rounded-full border border-[#39406e] bg-[#0b0f24]/90 px-4 py-1.5 text-sm font-black shadow-[0_8px_20px_rgba(0,0,0,0.5)]">
                部屋コード
              </p>
              <p
                className="rounded-2xl border-2 border-[var(--host)] bg-[#0d0d24]/95 px-6 py-2 text-4xl font-black tracking-[0.25em] text-[#fdfbf5] shadow-[0_10px_28px_rgba(0,0,0,0.55)]"
                role="status"
                aria-label={`部屋コード ${state.code.split("").join(" ")}`}
              >
                {state.code}
              </p>
              <button
                type="button"
                onClick={() => void copyCode(state.code)}
                className="rounded-full bg-[var(--host)] px-5 py-2.5 text-sm font-black text-white"
              >
                {copied ? "コピーしたよ" : "コードをコピー"}
              </button>
              <p className="text-xs font-bold text-[var(--dim)]">
                このコードを相手に伝えてね。2人揃ったら対戦開始。
              </p>
            </div>
          ) : (
            <>
              <div
                key={`${state.round}-${state.matchWins[0]}-${state.matchWins[1]}`}
                className="cups-dealt absolute inset-0 z-10"
              >
                {state.cups.map((cup) => (
                  <CupView
                    key={`${cup.id}-${state.spiceNonce}`}
                    cup={cup}
                    selected={selectedCup === cup.id}
                    selectedColor={PLAYER_COLOR_HEX[you] ?? "#e0218a"}
                    revealed={state.phase === "reveal" && state.lastCupId === cup.id}
                    stage={
                      state.phase === "roundEnd" && state.resetStage >= 2
                        ? "gone"
                        : state.phase === "roundEnd" &&
                            state.resetStage === 1 &&
                            cup.state === "full"
                          ? "clearing"
                          : cup.state === "full"
                            ? "full"
                            : state.phase === "reveal" && state.lastCupId === cup.id
                              ? state.revealStage >= 3
                                ? "fade"
                                : state.revealStage === 2
                                  ? "empty"
                                  : state.revealStage === 1
                                    ? "half"
                                    : "full"
                              : "gone"
                    }
                    shaking={state.spiceNonce > 0}
                    disabled={!isMyTurn || cup.state !== "full"}
                    peekMode={peekMode}
                    onTap={() => onCupTap(cup)}
                  />
                ))}
              </div>

              {selectedCupObj && selectedCupObj.state === "full" && (
                <SelectedCupLabel
                  cup={selectedCupObj}
                  color={PLAYER_COLOR_HEX[you] ?? "#e0218a"}
                />
              )}

              {state.phase === "reveal" && state.lastOpeningSpicy && (
                <div
                  className="pointer-events-none absolute left-1/2 top-[34%] z-40 -translate-x-1/2 -rotate-2 whitespace-nowrap rounded-2xl border-2 border-[#ff8a7a] bg-[#7a1408]/90 px-4 py-2 text-center shadow-[0_10px_28px_rgba(0,0,0,0.55)]"
                  role="status"
                >
                  <p className="text-xl font-black leading-tight text-[#ffd9d2]">開幕激辛！</p>
                  <p className="text-[11px] font-bold leading-tight text-[#ffb3a3]">
                    「おかわり」カード獲得
                  </p>
                </div>
              )}
              {state.phase === "roundEnd" &&
                (state.resetStage === 0 ? (
                  <div className="absolute inset-0 z-40 flex items-center justify-center rounded-[1.6rem] bg-[#0b0f24]/70">
                    <p className="text-lg font-black">次の6品を用意してもらってる…</p>
                  </div>
                ) : (
                  <div className="pointer-events-none absolute inset-x-0 top-[47%] z-20 flex justify-center">
                    <p className="rounded-full border border-[#39406e] bg-[#0b0f24]/85 px-4 py-1.5 text-sm font-black shadow-[0_8px_20px_rgba(0,0,0,0.5)]">
                      次の6品を用意してもらってる…
                    </p>
                  </div>
                ))}
              {state.phase === "matchEnd" && state.winner !== null && (
                <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 rounded-[1.6rem] bg-[#0b0f24]/85 px-4 text-center">
                  <p
                    className="text-3xl font-black"
                    style={{ color: PLAYER_COLORS[state.winner] ?? "var(--cream)" }}
                  >
                    {state.players[state.winner]?.name ?? ""}の勝ち！
                  </p>
                  <p className="text-sm text-[var(--dim)]">
                    ポイント {state.players[0]?.name} {state.players[0]?.points} −{" "}
                    {state.players[1]?.points} {state.players[1]?.name} ／ ライフ{" "}
                    {state.players[0]?.name} {state.players[0]?.lives} −{" "}
                    {state.players[1]?.lives} {state.players[1]?.name}
                  </p>
                  <p className="text-xs font-bold text-[var(--dim)]">通算 {winsText}</p>
                  {opponent?.left ? (
                    <p className="mt-1 text-sm font-bold text-[#ffb3a3]">
                      相手は退店したよ。新しい部屋を作ってね。
                    </p>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={state.rematchVotes[you] === true || act.isPending}
                        onClick={() => act.mutate({ kind: "rematch" })}
                        className="mt-2 rounded-full px-6 py-3 text-base font-black text-white disabled:opacity-50"
                        style={{ background: myColor }}
                      >
                        {state.rematchVotes[you] ? "相手の返事を待ってる…" : "もう一回"}
                      </button>
                      {state.rematchVotes[opp] && !state.rematchVotes[you] && (
                        <p className="text-xs font-bold text-[#cfd6b8]" role="status">
                          {oppName}はもう一回やりたいみたい
                        </p>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => leaveRoom.mutate()}
                    className="mt-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2 text-sm font-bold"
                  >
                    部屋を出る
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        {me && (
          <div className="mt-2.5 flex justify-center">
            <PlayerStatus
              name={me.name}
              colorIndex={you}
              lives={me.lives}
              points={me.points}
              shield={me.shield}
              active={isMyTurn}
              handCount={null}
              variant="row"
            />
          </div>
        )}

        {state.phase !== "waiting" && (
          <div className="mt-1 text-center" role="status">
            <p className="whitespace-nowrap text-[11px] leading-tight text-[var(--dim)]">
              通算 {winsText}
              {opponent && !opponent.online && !opponent.left && state.phase !== "matchEnd"
                ? `・${oppName}は離席中かも`
                : ""}
            </p>
          </div>
        )}

        {notice && (
          <p role="status" className="mt-2 rounded-2xl border border-[#7a3a2e] bg-[#3a1f24] px-4 py-2.5 text-center text-sm font-bold text-[#ffb3a3]">
            {notice}
          </p>
        )}

        {state.phase === "waiting" ? (
          <div className="mt-4 text-center">
            <p className="text-sm font-bold text-[var(--dim)]" role="status">
              {me?.name}として入室中。相手がコードで入ったら、すぐ対戦が始まるよ。
            </p>
            <button
              type="button"
              onClick={() => leaveRoom.mutate()}
              className="mt-3 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 text-sm font-bold"
            >
              部屋を閉じてロビーに戻る
            </button>
          </div>
        ) : (
          <>
            <div className="mt-1.5">
              {peekMode ? (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
                  <p className="text-sm font-bold">覗く品を選んでね</p>
                  <button
                    type="button"
                    onClick={() => setPeekMode(false)}
                    className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-bold"
                  >
                    やめる
                  </button>
                </div>
              ) : (
                <>
                  <div className="relative mb-1 flex h-6 items-center justify-center">
                    {isAutoPhase && !showRules && (
                      <span aria-hidden="true" className="absolute left-0 text-[11px] font-bold text-[var(--dim)]">
                        タップでも進むよ
                      </span>
                    )}
                    <p className="text-center text-sm font-bold text-[var(--dim)]">
                      {state.phase === "matchEnd"
                        ? "対戦終了"
                        : isMyTurn
                          ? selectedCup === null
                            ? "あなたの番。品を1つ選んでね"
                            : `${selectedCupName}。誰がいただく？`
                          : state.phase === "reveal"
                            ? "結果表示中…"
                            : state.phase === "roundEnd"
                              ? "次の6品を用意してもらってる…"
                              : `${oppName}の番…`}
                    </p>
                    {isAutoPhase && !showRules && (
                      <button
                        type="button"
                        aria-label="次へ進む"
                        onClick={advanceNow}
                        className="absolute right-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs font-black text-[var(--text)]"
                      >
                        次へ <span aria-hidden="true" className="motion-safe:animate-pulse">▶</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      disabled={!isMyTurn || selectedCup === null}
                      onClick={() => onDrink("self")}
                      className="rounded-2xl px-4 py-3 text-base font-black text-white disabled:pointer-events-none disabled:opacity-35"
                      style={{ background: myColor }}
                    >
                      自分でいただく
                    </button>
                    <button
                      type="button"
                      disabled={!isMyTurn || selectedCup === null}
                      onClick={() => onDrink("opponent")}
                      className={`truncate rounded-2xl px-4 py-3 font-black text-[#141a33] disabled:pointer-events-none disabled:opacity-35 ${
                        oppName.length > 6 ? "text-sm" : "text-base"
                      }`}
                      style={{ background: PLAYER_COLORS[opp] ?? "var(--guest)" }}
                    >
                      {oppName}にどうぞ
                    </button>
                  </div>
                </>
              )}
            </div>

            <div className="mt-2.5">
              <p className="mb-1.5 flex items-baseline justify-between text-xs font-bold text-[var(--dim)]">
                あなたのトリックカード
                {isMyTurn && state.cardPlayedThisTurn ? "（このターンは使用済み）" : "（1ターン1枚まで）"}
                <span className="text-[11px] font-bold">設定・ログは下 ↓</span>
              </p>
              {state.yourHand.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-[var(--border)] px-4 py-3 text-sm text-[var(--dim)]">
                  手札なし。次のラウンドで1枚補充されるよ。
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-2.5">
                  {state.yourHand.map((card, i) => {
                    const meta = CARD_META[card];
                    const addSpicyBlocked =
                      card === "addSpicy" && state.fullCount - state.spicyLeft < 2;
                    const disabled =
                      !isMyTurn ||
                      state.cardPlayedThisTurn ||
                      (card === "shield" && (me?.shield ?? false)) ||
                      addSpicyBlocked;
                    const armed = card === "peek" && peekMode;
                    return (
                      <button
                        key={`${card}-${i}`}
                        type="button"
                        disabled={disabled}
                        onClick={() => onCard(card)}
                        aria-label={`トリックカード ${meta.name}：${meta.desc}${addSpicyBlocked ? "（今は使えない：まろやかが2品以上必要）" : ""}`}
                        className={`flex flex-col items-center gap-0.5 rounded-2xl border px-2 py-2.5 text-center ${
                          addSpicyBlocked && isMyTurn && !state.cardPlayedThisTurn
                            ? "disabled:pointer-events-none disabled:opacity-70"
                            : "disabled:pointer-events-none disabled:opacity-40"
                        } ${
                          armed
                            ? "bg-[#3a1f3f]"
                            : "border-[var(--border)] bg-[var(--surface)]"
                        }`}
                        style={armed ? { borderColor: myColor } : undefined}
                      >
                        <CardIcon card={card} />
                        <span className="text-sm font-black leading-tight">{meta.name}</span>
                        <span className="text-[11px] leading-tight text-[var(--dim)]">{meta.desc}</span>
                        {addSpicyBlocked && (
                          <span className="text-[11px] font-bold leading-tight text-[var(--spicy)]">
                            まろやかが2品以上必要
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        <section aria-label="設定" className="mt-6">
          <h2 className="mb-2 text-xs font-bold text-[var(--dim)]">設定</h2>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="whitespace-nowrap text-[13px] font-bold tracking-wide text-[var(--dim)]">
              部屋コード {state.code}
              {state.phase !== "waiting" ? `・ラウンド ${state.round}` : ""}
            </p>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => setShowRules(true)}
                className="whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold"
              >
                ルール
              </button>
              {state.phase !== "waiting" && state.phase !== "matchEnd" && (
                <button
                  type="button"
                  onClick={() => setConfirmLeave((prev) => !prev)}
                  className="whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold"
                >
                  退店する
                </button>
              )}
            </div>
          </div>
          {confirmLeave && (
            <div className="mt-2 rounded-2xl border border-[#7a3a2e] bg-[#3a1f24] px-4 py-3" role="alert">
              <p className="text-sm font-bold text-[#ffb3a3]">
                対戦の途中で退店すると、その時点で{oppName}の勝ちになるよ。退店する？
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => leaveRoom.mutate()}
                  className="rounded-full bg-[#e23b2e] px-4 py-2 text-sm font-black text-white"
                >
                  退店する
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLeave(false)}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-bold"
                >
                  やめる
                </button>
              </div>
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {audioToggles}
            {bgmOn && state.phase !== "waiting" && (
              <span className="ml-auto text-[11px] font-bold text-[var(--dim)]" role="status">
                曲：{me?.lives === 1 ? "ピンチ版（ハートあと1つ）" : "通常版"}
              </span>
            )}
          </div>
        </section>

        {state.phase !== "waiting" && (
          <section aria-label="対戦ログ" className="mt-5">
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-xs font-bold text-[var(--dim)]">対戦ログ</h2>
              <span className="text-[11px] text-[var(--dim)]">{state.log.length}件</span>
            </div>
            <div
              ref={logScrollRef}
              tabIndex={0}
              data-no-advance=""
              aria-label="対戦ログ（スクロールできます）"
              onScroll={(e) => {
                const el = e.currentTarget;
                logStickRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              }}
              className="h-40 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]/70 px-3 py-2.5 sm:h-48"
            >
              <ol className="space-y-1.5">
                {state.log.map((entry) => (
                  <li key={entry.id} className="flex gap-2 text-[13px] leading-snug">
                    <span
                      aria-hidden="true"
                      className="mt-[7px] h-2 w-2 shrink-0 rounded-full"
                      style={{ background: LOG_TONE_COLORS[entry.tone] }}
                    />
                    <span>{entry.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        )}

        <p className="mt-4 text-center text-[11px] text-[var(--dim)]">
          自分でいただいてまろやかなら1ポイント、相手にどうぞしてまろやかだと相手に2ポイント。{POINTS_TO_WIN}ポイント先取か、相手のライフを0にしたら勝ち。
        </p>
      </main>
      {rulesDialog}
    </div>
  );
}

// ---------- pieces ----------

function PlayerStatus(props: {
  name: string;
  colorIndex: number;
  lives: number;
  points: number;
  shield: boolean;
  active: boolean;
  handCount: number | null;
  variant: "stack" | "row";
}) {
  const color = PLAYER_COLORS[props.colorIndex] ?? "var(--host)";
  const isStack = props.variant === "stack";
  const iconColor = isStack && props.colorIndex === 1 ? "#c2dc7e" : color;
  const hearts = (
    <span aria-label={`ライフ ${props.lives}`} className="flex gap-0.5">
      {Array.from({ length: START_LIVES }, (_, i) => (
        <Heart
          key={i}
          filled={i < props.lives}
          color={iconColor}
          size={isStack ? 12 : 16}
          emptyStroke={isStack ? "#aeb7dc" : undefined}
        />
      ))}
    </span>
  );
  const stars = (
    <span aria-label={`ポイント ${props.points}`} className="flex items-center gap-0.5">
      {Array.from({ length: POINTS_TO_WIN }, (_, i) => (
        <Star
          key={i}
          filled={i < props.points}
          size={isStack ? 10 : 13}
          emptyStroke={isStack ? "#aeb7dc" : undefined}
        />
      ))}
      <span
        className={`ml-0.5 font-black tabular-nums ${isStack ? "text-[10px] text-[#fff3d6]" : "text-[11px]"}`}
      >
        {props.points}/{POINTS_TO_WIN}
      </span>
    </span>
  );
  const borderStyle = isStack
    ? {
        borderColor: props.active ? iconColor : "#8b96c9",
        boxShadow: props.active
          ? `0 0 0 1px rgba(4,6,16,0.95), 0 0 0 3px ${PLAYER_COLOR_HEX[props.colorIndex] ?? "#e0218a"}e6, inset 0 1px 0 rgba(246,234,216,0.22), 0 8px 18px rgba(0,0,0,0.6)`
          : "0 0 0 1px rgba(4,6,16,0.95), inset 0 1px 0 rgba(246,234,216,0.18), 0 8px 18px rgba(0,0,0,0.6)",
      }
    : {
        borderColor: props.active ? color : "var(--border)",
        boxShadow: props.active ? `0 0 0 2px ${color}` : "0 6px 16px rgba(0,0,0,0.35)",
      };
  if (isStack) {
    return (
      <div
        className="relative z-10 flex max-w-[46vw] flex-col items-center gap-1 rounded-xl border-2 bg-[#090d20]/[0.97] px-2 py-1.5 backdrop-blur-[2px]"
        style={borderStyle}
      >
        <span className="flex items-center gap-1.5">
          <span className="max-w-[18vw] truncate text-[12px] font-black leading-none text-[#fff8ea] [text-shadow:0_1px_2px_rgba(0,0,0,0.9)]">
            {props.name}
          </span>
          {props.active && (
            <span className="text-[10px] font-black leading-none" style={{ color: iconColor }}>
              の番
            </span>
          )}
          {hearts}
        </span>
        <span className="flex items-center gap-1.5 whitespace-nowrap text-[10px] font-bold leading-none text-[#e2e7fb]">
          {stars}
          {props.handCount !== null && <span>手札{props.handCount}枚</span>}
          {props.shield && <span className="text-[#7cc7e8]">お水</span>}
          {/* Presence is shown under the scene instead: widening this
              chip would cover the speech bubble. */}
        </span>
      </div>
    );
  }
  return (
    <div
      className="flex max-w-full items-center gap-2 rounded-full border bg-[#1e2547]/95 py-1 pl-1 pr-3"
      style={borderStyle}
    >
      <span
        aria-hidden="true"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-black text-white"
        style={{ background: color }}
      >
        {props.name.slice(0, 1)}
      </span>
      <span className="max-w-[36vw] truncate text-sm font-black leading-none">
        {props.name}
        {props.active && (
          <span className="ml-1 text-[10px] font-bold" style={{ color }}>
            の番
          </span>
        )}
      </span>
      {hearts}
      {stars}
      {props.shield && (
        <span className="text-[10px] font-bold text-[#7cc7e8]">お水（このターン）</span>
      )}
    </div>
  );
}

function Heart({
  filled,
  color,
  size = 18,
  emptyStroke = "#5a6396",
}: {
  filled: boolean;
  color: string;
  size?: number;
  emptyStroke?: string;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 21s-7.5-4.9-10-9.3C.4 8.6 2.3 5 5.7 5c2 0 3.4 1.1 4.3 2.4h4C15 6.1 16.4 5 18.3 5c3.4 0 5.3 3.6 3.7 6.7C19.5 16.1 12 21 12 21z"
        transform="scale(0.92) translate(1 0)"
        fill={filled ? color : "none"}
        stroke={filled ? color : emptyStroke}
        strokeWidth="1.8"
      />
    </svg>
  );
}

function Star({
  filled,
  size = 15,
  emptyStroke = "#5a6396",
}: {
  filled: boolean;
  size?: number;
  emptyStroke?: string;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"
        fill={filled ? "#f5c542" : "none"}
        stroke={filled ? "#f5c542" : emptyStroke}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CardIcon({ card }: { card: CardType }) {
  const stroke = "var(--cream)";
  if (card === "peek") {
    return (
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="1.8" aria-hidden="true">
        <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
        <circle cx="12" cy="12" r="3.2" fill={stroke} stroke="none" />
      </svg>
    );
  }
  if (card === "addSpicy") {
    return (
      <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M10.5 3.5c3.2 4.2 5.2 6.4 5.2 10a5.2 5.2 0 1 1-10.4 0c0-3.6 2-5.8 5.2-10z"
          fill="#e23b2e"
          stroke="#ffb03a"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path
          d="M10.5 10.5c1.6 2 2.6 3.1 2.6 4.6a2.6 2.6 0 1 1-5.2 0c0-1.5 1-2.6 2.6-4.6z"
          fill="#ffb03a"
        />
        <path
          d="M18.5 3v6M15.5 6h6"
          fill="none"
          stroke="#ffb03a"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (card === "skip") {
    return (
      <svg width="26" height="26" viewBox="0 0 24 24" fill={stroke} aria-hidden="true">
        <path d="M5 5l7 7-7 7z" />
        <path d="M12.5 5l7 7-7 7z" />
      </svg>
    );
  }
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#7cc7e8" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5S5.5 10.6 5.5 15a6.5 6.5 0 0 0 13 0C18.5 10.6 12 3.5 12 3.5z" fill="rgba(124,199,232,0.25)" />
    </svg>
  );
}

// The six items sit directly on the dark round table in a ring —
// top pair, side pair, bottom pair — faintly echoing a revolver
// cylinder, exactly as in the solo game.
const CUP_LAYOUT = [
  { x: 37.5, y: 61.5, scale: 0.92 },
  { x: 62.5, y: 61.5, scale: 0.92 },
  { x: 81.5, y: 71, scale: 1 },
  { x: 61, y: 81, scale: 1.08 },
  { x: 39, y: 81, scale: 1.08 },
  { x: 18.5, y: 71, scale: 1 },
] as const;

const LOOK_IMAGES: Record<CupLook, string> = {
  coffee: coffeeImg,
  melonSoda: melonSodaImg,
  parfait: parfaitImg,
  tea: teaImg,
  orangeJuice: orangeJuiceImg,
  pudding: puddingImg,
};
const LOOK_HALF_IMAGES: Record<CupLook, string> = {
  coffee: coffeeHalfImg,
  melonSoda: melonSodaHalfImg,
  parfait: parfaitHalfImg,
  tea: teaHalfImg,
  orangeJuice: orangeJuiceHalfImg,
  pudding: puddingHalfImg,
};
const LOOK_EMPTY_IMAGES: Record<CupLook, string> = {
  coffee: coffeeEmptyImg,
  melonSoda: melonSodaEmptyImg,
  parfait: parfaitEmptyImg,
  tea: teaEmptyImg,
  orangeJuice: orangeJuiceEmptyImg,
  pudding: puddingEmptyImg,
};
type CupStage = "full" | "half" | "empty" | "fade" | "clearing" | "gone";
const LOOK_HEIGHTS: Record<CupLook, number> = {
  coffee: 66,
  melonSoda: 92,
  parfait: 92,
  tea: 66,
  orangeJuice: 82,
  pudding: 64,
};

function CupView(props: {
  cup: Cup;
  selected: boolean;
  selectedColor: string;
  revealed: boolean;
  stage: CupStage;
  shaking: boolean;
  disabled: boolean;
  peekMode: boolean;
  onTap: () => void;
}) {
  const { cup } = props;
  const drunk = cup.state !== "full";
  const gone = props.stage === "gone";
  const fading = props.stage === "fade";
  const clearing = props.stage === "clearing";
  const spicyShown =
    (cup.state === "spicy" || cup.state === "shielded") &&
    (props.stage === "full" || props.stage === "half");
  const hot = cup.look === "coffee" || cup.look === "tea";
  const layout = CUP_LAYOUT[cup.id] ?? CUP_LAYOUT[0];
  const label = drunk
    ? cup.state === "spicy"
      ? "激辛！"
      : cup.state === "shielded"
        ? "激辛・無効化"
        : null
    : props.selected
      ? "選択中"
      : null;
  const labelStyle =
    !drunk && props.selected
      ? { background: props.selectedColor, color: "#ffffff" }
      : cup.state === "spicy"
        ? { background: "#e23b2e", color: "#ffffff" }
        : cup.state === "shielded"
          ? { background: "#2b7fb8", color: "#ffffff" }
          : cup.state === "safe"
            ? { background: "#4d7c3a", color: "#ffffff" }
            : { background: "rgba(11,15,36,0.72)", color: "var(--cream)" };
  const peekedBy = [0, 1].filter((i) => cup.peekedBy[i]);
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onTap}
      aria-label={
        gone
          ? `${LOOK_NAMES[cup.look]}：いただき終わり`
          : clearing
            ? `${LOOK_NAMES[cup.look]}：お下げ中`
            : drunk
              ? `${LOOK_NAMES[cup.look]}：${label ?? "まろやか"}`
              : props.peekMode
                ? `${LOOK_NAMES[cup.look]}を覗く`
                : `${LOOK_NAMES[cup.look]}を選ぶ${
                    peekedBy.length > 0 ? "（のぞき見済み）" : ""
                  }${
                    cup.yourKnowledge !== null
                      ? `（結果：${cup.yourKnowledge ? "激辛" : "安全"}）`
                      : ""
                  }`
      }
      aria-pressed={props.selected}
      className={`pointer-events-none absolute flex w-[25%] max-w-[104px] flex-col items-center rounded-xl transition-transform disabled:cursor-default ${
        props.selected && !drunk ? "cup-selected" : ""
      } ${clearing ? "cup-clearing" : ""}`}
      style={{
        left: `${layout.x}%`,
        top: `${layout.y}%`,
        transform: `translate(-50%, -50%) scale(${
          layout.scale * (props.selected && !drunk ? 1.12 : 1)
        })`,
        zIndex: Math.round(layout.y),
        visibility: gone ? "hidden" : "visible",
      }}
    >
      {/* Eye marks in each peeker's own color; the mark itself does
          not reveal the result. */}
      {!drunk && peekedBy.length > 0 && (
        <span aria-hidden="true" className="absolute left-0 top-0 z-10 flex gap-0.5">
          {peekedBy.map((i) => (
            <span
              key={i}
              className="flex h-5 w-5 items-center justify-center rounded-md border border-white/70 shadow"
              style={{ background: PLAYER_COLORS[i] }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"
                  stroke="#ffffff"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="12" r="3" fill="#ffffff" />
              </svg>
            </span>
          ))}
        </span>
      )}
      {cup.yourKnowledge !== null && !drunk && (
        <span
          className="absolute right-0 top-0 z-10 rounded-md px-1.5 py-0.5 text-[10px] font-black text-white shadow"
          style={{ background: cup.yourKnowledge ? "var(--spicy)" : "#4d7c3a" }}
        >
          {cup.yourKnowledge ? "激辛" : "安全"}
        </span>
      )}
      {cup.state === "shielded" &&
        (props.stage === "full" || props.stage === "half") && (
          <span className="absolute right-0 top-5 z-10 rounded-md bg-[#2b7fb8] px-1.5 py-0.5 text-[10px] font-black text-white shadow">
            お水
          </span>
        )}
      <span
        className={`relative block ${props.shaking && !drunk ? "cup-shaking" : ""} ${
          props.revealed && props.stage === "full" ? "cup-revealed" : ""
        } ${fading ? "cup-fading" : ""}`}
      >
        <span
          aria-hidden="true"
          className="absolute bottom-[-3px] left-1/2 h-[14px] w-[86%] -translate-x-1/2 rounded-[50%]"
          style={{
            background:
              props.selected && !drunk
                ? `radial-gradient(ellipse at center, ${props.selectedColor}8c 0%, ${props.selectedColor}2e 55%, transparent 72%)`
                : spicyShown
                  ? "radial-gradient(ellipse at center, rgba(226,59,46,0.5) 0%, rgba(226,59,46,0.15) 55%, transparent 72%)"
                  : "radial-gradient(ellipse at center, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.25) 55%, transparent 72%)",
          }}
        />
        {((hot && !drunk) || spicyShown) && (
          <span aria-hidden="true" className="steam-pixels absolute -top-3 left-1/2 z-10 flex -translate-x-1/2 gap-[5px]">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="block h-[9px] w-[3px]"
                style={{
                  background: spicyShown
                    ? "rgba(255,122,107,0.9)"
                    : "rgba(246,234,216,0.75)",
                  clipPath:
                    "polygon(30% 100%, 70% 100%, 100% 55%, 65% 30%, 85% 0, 35% 0, 15% 35%, 45% 60%)",
                }}
              />
            ))}
          </span>
        )}
        <img
          src={
            props.stage === "half"
              ? LOOK_HALF_IMAGES[cup.look]
              : props.stage === "empty" || fading || gone
                ? LOOK_EMPTY_IMAGES[cup.look]
                : LOOK_IMAGES[cup.look]
          }
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-auto relative block w-auto select-none"
          style={{
            height: `${LOOK_HEIGHTS[cup.look]}px`,
            maxWidth: "100%",
            filter: drunk
              ? spicyShown
                ? "saturate(1.15) drop-shadow(0 0 9px rgba(226,59,46,0.75))"
                : props.stage === "empty" || fading
                  ? "saturate(0.85) brightness(0.97) drop-shadow(0 5px 6px rgba(0,0,0,0.45))"
                  : "drop-shadow(0 5px 6px rgba(0,0,0,0.45))"
              : props.selected
                ? `drop-shadow(0 0 10px ${props.selectedColor}e6)`
                : "drop-shadow(0 5px 6px rgba(0,0,0,0.45))",
          }}
        />
        {spicyShown && (
          <span aria-hidden="true" className="absolute left-1/2 top-[34%] z-10 -translate-x-1/2 -translate-y-1/2">
            <svg width="30" height="34" viewBox="0 0 24 28" aria-hidden="true">
              <path
                d="M12 1c4.5 6 7.5 9 7.5 14a7.5 7.5 0 1 1-15 0C4.5 10 7.5 7 12 1z"
                fill="#ffb03a"
                stroke="#fff3d6"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path d="M12 10c2.2 2.8 3.6 4.2 3.6 6.2a3.6 3.6 0 1 1-7.2 0c0-2 1.4-3.4 3.6-6.2z" fill="#ffe08a" />
            </svg>
          </span>
        )}
      </span>
      <span
        aria-hidden={label === null || (!drunk && props.selected) || gone}
        className={`pointer-events-none relative z-10 -mt-0.5 rounded-md px-2 py-0.5 text-[11px] font-black leading-tight transition-opacity duration-300 ${
          label === null || (!drunk && props.selected) || gone
            ? "invisible opacity-0"
            : fading
              ? "cup-fading"
              : ""
        }`}
        style={{ ...labelStyle, boxShadow: "2px 2px 0 rgba(0,0,0,0.45)" }}
      >
        {label ?? "選択中"}
      </span>
    </button>
  );
}

// The 「選択中」 label lives in its own front layer so a nearer item
// never covers it, as in the solo game.
function SelectedCupLabel(props: { cup: Cup; color: string }) {
  const layout = CUP_LAYOUT[props.cup.id] ?? CUP_LAYOUT[0];
  const scale = layout.scale * 1.12;
  const offsetY = (LOOK_HEIGHTS[props.cup.look] / 2 - 1) * scale;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute z-[35] whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-black leading-tight text-white"
      style={{
        left: `${layout.x}%`,
        top: `calc(${layout.y}% + ${offsetY}px)`,
        transform: `translate(-50%, -50%) scale(${scale})`,
        background: props.color,
        boxShadow: "2px 2px 0 rgba(0,0,0,0.45)",
      }}
    >
      選択中
    </span>
  );
}
