// Online two-player Russian roulette cafe.
//
// The server owns the full game state (spicy placement, both hands,
// peek knowledge) in memory (a Map) as objects. Clients only ever
// receive a per-player projection: the opponent's hand contents,
// unrevealed spicy flags, and the opponent's peek results never
// leave the server. Identity is a random per-player token (only its
// SHA-256 hash is stored) plus the 6-character room code, so the
// game works for anyone who opens the public URL. Rooms live only
// in this process: a restart (including Render free-tier sleep)
// clears them, which is fine for a casual match.
//
// Rules mirror the solo game 「マルとロシアンルーレット」 exactly:
// 6 items, 1-2 spicy; on your turn pick an item and drink it
// yourself (mild = 1 point) or serve it to the opponent (mild =
// opponent +2 points); spicy = drinker loses 1 life (3 each);
// first to 5 points or opponent at 0 lives wins. A round ends when
// the spicy items run out, or when the mild ones do (the remaining
// spicy items are cleared away). One trick card per turn: peek
// (result private, eye mark in your color), water (nullifies this
// turn's own spicy only), add-spicy (only while 2+ mild remain,
// wipes peek knowledge), refill (another turn after drinking).
// Opening hands are two different cards, round refills avoid
// duplicates, and an opening spicy grants the drinker a refill card.


// ---------- types ----------

type PlayerIndex = 0 | 1;
type CardType = "peek" | "addSpicy" | "skip" | "shield";
type Phase = "waiting" | "play" | "reveal" | "roundEnd" | "matchEnd";
type CupState = "full" | "safe" | "spicy" | "shielded";
type CupLook = "coffee" | "melonSoda" | "parfait" | "tea" | "orangeJuice" | "pudding";
type LogTone = "round" | "card" | "safe" | "spicy" | "shield" | "system";

interface Cup {
  id: number;
  spicy: boolean;
  state: CupState;
  look: CupLook;
}

interface LogEntry {
  id: number;
  tone: LogTone;
  text: string;
}

interface PlayerState {
  name: string;
  tokenHash: string;
  lastSeenAt: number;
  left: boolean;
}

interface GameState {
  phase: Phase;
  players: PlayerState[];
  turn: PlayerIndex;
  round: number;
  roundStarter: PlayerIndex;
  matchStarter: PlayerIndex;
  cups: Cup[];
  lives: [number, number];
  points: [number, number];
  hands: [CardType[], CardType[]];
  knowledge: [Record<string, boolean>, Record<string, boolean>];
  shield: [boolean, boolean];
  skipOpponent: boolean;
  cardPlayedThisTurn: boolean;
  drinksThisRound: number;
  lastCupId: number | null;
  revealStage: number;
  resetStage: number;
  lastSpicy: boolean;
  lastOpeningSpicy: boolean;
  pendingWinner: PlayerIndex | null;
  winner: PlayerIndex | null;
  message: string;
  log: LogEntry[];
  spiceNonce: number;
  rematchVotes: [boolean, boolean];
  matchWins: [number, number];
  lastEvent: string;
  version: number;
}

const POINTS_TO_WIN = 5;
const START_LIVES = 3;
const CARD_POOL: CardType[] = ["peek", "addSpicy", "skip", "shield"];
const CUP_LOOKS: CupLook[] = ["coffee", "melonSoda", "parfait", "tea", "orangeJuice", "pudding"];
const LOOK_NAMES: Record<CupLook, string> = {
  coffee: "コーヒー",
  melonSoda: "メロンクリームソーダ",
  parfait: "パフェ",
  tea: "紅茶",
  orangeJuice: "オレンジジュース",
  pudding: "プリンアラモード",
};

const other = (p: PlayerIndex): PlayerIndex => (p === 0 ? 1 : 0);
const pick = <T,>(arr: readonly T[], fallback: T): T =>
  arr[Math.floor(Math.random() * arr.length)] ?? fallback;

function shuffled<T>(arr: readonly T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i] as T;
    a[i] = a[j] as T;
    a[j] = tmp;
  }
  return a;
}

// Wide items (coffee, tea, pudding) must not both land on the front
// pair of the table ring, or their saucers overlap.
const WIDE_LOOKS: readonly CupLook[] = ["coffee", "tea", "pudding"];
const FRONT_CUP_IDS = [3, 4] as const;

function dealLooks(): CupLook[] {
  let looks = shuffled(CUP_LOOKS);
  while (FRONT_CUP_IDS.every((id) => WIDE_LOOKS.includes(looks[id] ?? "coffee"))) {
    looks = shuffled(CUP_LOOKS);
  }
  return looks;
}

function dealCups(): { cups: Cup[]; spicyCount: number } {
  const spicyCount = Math.random() < 0.5 ? 1 : 2;
  const flags = shuffled([
    ...Array.from({ length: spicyCount }, () => true),
    ...Array.from({ length: 6 - spicyCount }, () => false),
  ]);
  const looks = dealLooks();
  return {
    spicyCount,
    cups: flags.map((spicy, id) => ({
      id,
      spicy,
      state: "full" as CupState,
      look: looks[id] ?? "coffee",
    })),
  };
}

const drawOpeningHand = (): CardType[] => shuffled(CARD_POOL).slice(0, 2);

// Round refill: one card, never a type already in hand (while the
// hand is under the 3-card cap there is always such a type).
function refillHand(hand: CardType[]): CardType[] {
  if (hand.length >= 3) return hand;
  const candidates = CARD_POOL.filter((c) => !hand.includes(c));
  return [...hand, pick(candidates, "peek")];
}

const fullCups = (g: GameState) => g.cups.filter((c) => c.state === "full");
const spicyLeft = (g: GameState) => fullCups(g).filter((c) => c.spicy).length;
const safeLeft = (g: GameState) => fullCups(g).filter((c) => !c.spicy).length;

function appendLog(g: GameState, tone: LogTone, text: string) {
  g.log = [...g.log, { id: g.log.length, tone, text }].slice(-200);
}

const nameOf = (g: GameState, p: PlayerIndex) => g.players[p]?.name ?? `プレイヤー${p + 1}`;

// ---------- room / identity helpers ----------

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function makeCode(): string {
  return Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

function makeToken(): string {
  return Array.from(randomBytes(24), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashToken(token: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function sanitizeName(raw: string, fallback: string): string {
  const name = raw.trim().replace(/\s+/g, " ").slice(0, 10);
  return name.length > 0 ? name : fallback;
}

async function authenticate(g: GameState, token: string): Promise<PlayerIndex | null> {
  const hash = await hashToken(token);
  const idx = g.players.findIndex((p) => p.tokenHash === hash);
  return idx === 0 || idx === 1 ? idx : null;
}

// ---------- per-player projection (the secrecy boundary) ----------

export interface StateView {
  code: string;
  you: number;
  phase: Phase;
  version: number;
  players: Array<{
    name: string; lives: number; points: number; handCount: number;
    shield: boolean; online: boolean; left: boolean;
  }>;
  yourHand: CardType[];
  turn: number;
  round: number;
  cups: Array<{
    id: number; look: CupLook; state: CupState;
    peekedBy: boolean[]; yourKnowledge: boolean | null;
  }>;
  spicyLeft: number;
  fullCount: number;
  message: string;
  log: LogEntry[];
  lastCupId: number | null;
  revealStage: number;
  resetStage: number;
  lastSpicy: boolean;
  lastOpeningSpicy: boolean;
  cardPlayedThisTurn: boolean;
  winner: number | null;
  rematchVotes: boolean[];
  matchWins: number[];
  lastEvent: string;
  spiceNonce: number;
}

function project(g: GameState, code: string, you: PlayerIndex): StateView {
  const now = Date.now();
  return {
    code,
    you,
    phase: g.phase,
    version: g.version,
    players: g.players.map((p, i) => ({
      name: p.name,
      lives: g.lives[i as PlayerIndex] ?? START_LIVES,
      points: g.points[i as PlayerIndex] ?? 0,
      handCount: g.hands[i as PlayerIndex]?.length ?? 0,
      shield: g.shield[i as PlayerIndex] ?? false,
      online: now - p.lastSeenAt < 12_000,
      left: p.left,
    })),
    yourHand: g.hands[you],
    turn: g.turn,
    round: g.round,
    cups: g.cups.map((cup) => ({
      id: cup.id,
      look: cup.look,
      state: cup.state,
      peekedBy: [
        g.knowledge[0][cup.id] !== undefined,
        g.knowledge[1][cup.id] !== undefined,
      ],
      yourKnowledge: g.knowledge[you][cup.id] ?? null,
    })),
    spicyLeft: spicyLeft(g),
    fullCount: fullCups(g).length,
    message: g.message,
    log: g.log,
    lastCupId: g.lastCupId,
    revealStage: g.revealStage,
    resetStage: g.resetStage,
    lastSpicy: g.lastSpicy,
    lastOpeningSpicy: g.lastOpeningSpicy,
    cardPlayedThisTurn: g.cardPlayedThisTurn,
    winner: g.winner,
    rematchVotes: [...g.rematchVotes],
    matchWins: [...g.matchWins],
    lastEvent: g.lastEvent,
    spiceNonce: g.spiceNonce,
  };
}

export interface Envelope {
  ok: boolean;
  error: string | null;
  code: string | null;
  token: string | null;
  state: StateView | null;
}

const fail = (error: string): Envelope => ({
  ok: false, error, code: null, token: null, state: null,
});

// ---------- match flow (mirrors the solo game's transitions) ----------

function startMatch(g: GameState, starter: PlayerIndex, rematch: boolean) {
  const { cups, spicyCount } = dealCups();
  g.phase = "play";
  g.matchStarter = starter;
  g.roundStarter = starter;
  g.turn = starter;
  g.round = 1;
  g.cups = cups;
  g.lives = [START_LIVES, START_LIVES];
  g.points = [0, 0];
  g.hands = [drawOpeningHand(), drawOpeningHand()];
  g.knowledge = [{}, {}];
  g.shield = [false, false];
  g.skipOpponent = false;
  g.cardPlayedThisTurn = false;
  g.drinksThisRound = 0;
  g.lastCupId = null;
  g.revealStage = 0;
  g.resetStage = 0;
  g.lastSpicy = false;
  g.lastOpeningSpicy = false;
  g.pendingWinner = null;
  g.winner = null;
  g.rematchVotes = [false, false];
  g.spiceNonce = 0;
  g.message = rematch
    ? `再戦だね。6品のうち激辛は${spicyCount}品。${nameOf(g, starter)}からどうぞ。ちぇすと！`
    : `宇宙喫茶へようこそ。6品のうち激辛は${spicyCount}品。${nameOf(g, starter)}からどうぞ。ちぇすと！`;
  g.log = [];
  appendLog(
    g,
    "round",
    `${rematch ? "再戦開始" : "対戦開始"}。ラウンド1、6品のうち激辛は${spicyCount}品。${nameOf(g, starter)}からどうぞ。`,
  );
  g.lastEvent = "round";
}

function applyDrink(g: GameState, chooser: PlayerIndex, cupId: number, drinker: PlayerIndex) {
  const cup = g.cups.find((c) => c.id === cupId);
  if (!cup || cup.state !== "full") return;
  const spicy = cup.spicy;
  const openingSpicy = spicy && g.drinksThisRound === 0;
  // Water only protects the player who played it, on that same turn,
  // when they drink it themselves. Serving the opponent ends it.
  const hadShield = chooser === drinker && g.shield[drinker];
  const shieldExpiredUnused = chooser !== drinker && g.shield[chooser];
  const shielded = spicy && hadShield;
  g.shield = [false, false];
  if (spicy && !shielded) g.lives[drinker] = Math.max(0, g.lives[drinker] - 1);
  const fedOpponent = chooser !== drinker;
  const gainedPoints = fedOpponent ? 2 : 1;
  if (!spicy) g.points[drinker] += gainedPoints;

  g.pendingWinner =
    g.lives[drinker] <= 0
      ? other(drinker)
      : g.points[drinker] >= POINTS_TO_WIN
        ? drinker
        : null;

  const drinkerName = nameOf(g, drinker);
  const resultLine = shielded
    ? `激辛だったけどお水で無効化。${drinkerName}、助かったね。お水はここまで。`
    : spicy
      ? pick(
          [
            `激辛だね、${drinkerName}。……大丈夫？`,
            `激辛だよ、${drinkerName}。ライフが減るね。`,
            `……辛いやつだった。${drinkerName}、ライフ-1。`,
          ],
          `激辛だよ、${drinkerName}。`,
        )
      : hadShield
        ? `まろやか。${drinkerName}、${gainedPoints}ポイント。お水はこのターンの一品で終わりだね。`
        : fedOpponent
          ? pick(
              [
                `まろやか。${drinkerName}に2ポイント。相手にどうぞしてまろやかだと、相手に2ポイントだね。`,
                `安全な一品。${drinkerName}、2ポイントもらったよ。`,
              ],
              `まろやか。${drinkerName}に2ポイント。`,
            )
          : pick(
              [
                `まろやか。${drinkerName}、1ポイント。`,
                `安全な一品。${drinkerName}の1ポイントだね。`,
                `まろやか。……やるね、${drinkerName}。`,
              ],
              `まろやか。${drinkerName}、1ポイント。`,
            );
  const waterNote = shieldExpiredUnused
    ? ` ${nameOf(g, chooser)}のお水はこのターンで終わりだね。`
    : "";
  g.message = openingSpicy
    ? `開幕激辛！ ${resultLine}${waterNote} ${drinkerName}は「おかわり」カードを1枚もらったよ。`
    : `${resultLine}${waterNote}`;

  const logAction = fedOpponent
    ? `${nameOf(g, chooser)}が${LOOK_NAMES[cup.look]}を${drinkerName}にどうぞした`
    : `${drinkerName}が自分で${LOOK_NAMES[cup.look]}をいただいた`;
  const logResult = shielded
    ? "激辛だったけどお水で無効化。ライフは減らない。お水はこのターンの一品で終了。"
    : spicy
      ? `激辛！ ${drinkerName}のライフ-1（残り${g.lives[drinker]}）。`
      : `まろやか。${drinkerName}+${gainedPoints}ポイント${
          fedOpponent ? "（相手にどうぞしてまろやかだと相手に2ポイント）" : ""
        }。${hadShield ? "お水はこのターンの一品で終了。" : ""}`;
  appendLog(
    g,
    shielded ? "shield" : spicy ? "spicy" : "safe",
    `${logAction} → ${logResult}` +
      (shieldExpiredUnused
        ? `${nameOf(g, chooser)}のお水は相手にどうぞしたのでこのターンで終了。`
        : "") +
      (openingSpicy ? `開幕激辛！ ${drinkerName}は「おかわり」カードを獲得。` : "") +
      `（ポイント ${nameOf(g, 0)}${g.points[0]}−${g.points[1]}${nameOf(g, 1)}、ライフ ${nameOf(g, 0)}${g.lives[0]}−${g.lives[1]}${nameOf(g, 1)}）`,
  );

  cup.state = shielded ? "shielded" : spicy ? "spicy" : "safe";
  if (openingSpicy) g.hands[drinker] = [...g.hands[drinker], "skip"];
  g.drinksThisRound += 1;
  g.lastOpeningSpicy = openingSpicy;
  g.lastCupId = cupId;
  g.revealStage = 0;
  g.lastSpicy = spicy && !shielded;
  g.phase = "reveal";
  g.lastEvent = shielded ? "shield" : spicy ? "spicy" : "safe";
}

function resolveAfterReveal(g: GameState) {
  if (g.pendingWinner !== null) {
    const winner = g.pendingWinner;
    g.winner = winner;
    g.matchWins[winner] += 1;
    g.phase = "matchEnd";
    g.rematchVotes = [false, false];
    g.message = `${nameOf(g, winner)}の勝ち。もう一回やる？`;
    appendLog(
      g,
      "system",
      `対戦終了。${nameOf(g, winner)}の勝ち（ポイント ${nameOf(g, 0)}${g.points[0]}−${g.points[1]}${nameOf(g, 1)}、ライフ ${nameOf(g, 0)}${g.lives[0]}−${g.lives[1]}${nameOf(g, 1)}）。`,
    );
    g.lastEvent = "win";
    return;
  }
  const spicyRemaining = spicyLeft(g);
  const safeRemaining = safeLeft(g);
  if (spicyRemaining === 0 || safeRemaining === 0) {
    const safeExhausted = safeRemaining === 0 && spicyRemaining > 0;
    g.phase = "roundEnd";
    g.resetStage = 0;
    g.shield = [false, false];
    g.skipOpponent = false;
    g.message = safeExhausted
      ? `まろやかはもう残ってないね。残った激辛${spicyRemaining}品は、店員さんに下げてもらうね。次の6品、用意してもらうね。`
      : "激辛はもう残ってないね。次の6品、用意してもらうね。";
    appendLog(
      g,
      "round",
      safeExhausted
        ? `ラウンド${g.round}終了。まろやかが尽きたので、残った激辛${spicyRemaining}品は店員さんに下げてもらった。`
        : `ラウンド${g.round}終了。激辛はもう残っていない。`,
    );
    g.lastEvent = "round";
    return;
  }
  const again = g.skipOpponent;
  g.turn = again ? g.turn : other(g.turn);
  g.skipOpponent = false;
  g.cardPlayedThisTurn = false;
  g.phase = "play";
  g.message = again
    ? `${nameOf(g, g.turn)}、おかわりどうぞ。`
    : `${nameOf(g, g.turn)}の番。品を選んでね。`;
  g.lastEvent = "none";
}

function startNextRound(g: GameState) {
  const { cups, spicyCount } = dealCups();
  const starter = other(g.roundStarter);
  g.phase = "play";
  g.round += 1;
  g.roundStarter = starter;
  g.turn = starter;
  g.cups = cups;
  g.hands = [refillHand(g.hands[0]), refillHand(g.hands[1])];
  g.knowledge = [{}, {}];
  g.shield = [false, false];
  g.skipOpponent = false;
  g.cardPlayedThisTurn = false;
  g.drinksThisRound = 0;
  g.lastCupId = null;
  g.revealStage = 0;
  g.resetStage = 0;
  g.lastSpicy = false;
  g.lastOpeningSpicy = false;
  g.spiceNonce = 0;
  g.message = `ラウンド${g.round}。新しい6品、激辛は${spicyCount}品。カードも1枚ずつ補充。${nameOf(g, starter)}からどうぞ。`;
  appendLog(
    g,
    "round",
    `ラウンド${g.round}開始。新しい6品、激辛は${spicyCount}品。カード1枚ずつ補充。${nameOf(g, starter)}からどうぞ。`,
  );
  g.lastEvent = "round";
}

// Returns an error message, or null when the card was played.
function applyCard(
  g: GameState,
  player: PlayerIndex,
  card: CardType,
  peekCupId: number | undefined,
): string | null {
  if (card === "addSpicy" && safeLeft(g) < 2) {
    return "まろやかが2品以上残っていないと激辛追加は使えないよ。";
  }
  if (card === "shield" && g.shield[player]) {
    return "お水はもう用意してあるよ。";
  }
  const hand = [...g.hands[player]];
  const idx = hand.indexOf(card);
  if (idx < 0) return "そのカードは手札にないよ。";
  if (card === "peek") {
    const cup = g.cups.find((c) => c.id === peekCupId);
    if (!cup || cup.state !== "full") return "覗く品を選んでね。";
    hand.splice(idx, 1);
    g.hands[player] = hand;
    g.knowledge[player] = { ...g.knowledge[player], [cup.id]: cup.spicy };
    appendLog(
      g,
      "card",
      `${nameOf(g, player)}が「のぞき見」を使った（${LOOK_NAMES[cup.look]}）。結果は内緒。`,
    );
    g.message = `${nameOf(g, player)}がのぞき見。結果は内緒だね。`;
  } else if (card === "addSpicy") {
    hand.splice(idx, 1);
    g.hands[player] = hand;
    const safeFull = fullCups(g).filter((c) => !c.spicy);
    const target = pick(safeFull, safeFull[0] as Cup);
    target.spicy = true;
    // Contents changed: earlier peek results no longer hold.
    g.knowledge = [{}, {}];
    g.spiceNonce += 1;
    appendLog(
      g,
      "card",
      `${nameOf(g, player)}が「激辛追加」を使った。まろやか1品が激辛に変わった（どれかは不明）。残りの激辛は${spicyLeft(g)}品。のぞき見の結果は無効に。`,
    );
    g.message = `激辛追加。まろやかだった1品が激辛に変わったよ。どれかは分からないし、のぞき見の印も当てにならなくなったね。残りの激辛は${spicyLeft(g)}品だね。`;
  } else if (card === "skip") {
    hand.splice(idx, 1);
    g.hands[player] = hand;
    g.skipOpponent = true;
    appendLog(
      g,
      "card",
      `${nameOf(g, player)}が「おかわり」を使った。いただいたあともう一度${nameOf(g, player)}の番。`,
    );
    g.message = `${nameOf(g, player)}のおかわりカード。いただいたあと、もう一度${nameOf(g, player)}の番だよ。`;
  } else {
    hand.splice(idx, 1);
    g.hands[player] = hand;
    g.shield[player] = true;
    appendLog(
      g,
      "card",
      `${nameOf(g, player)}が「お水」を用意した。このターン自分でいただく一品だけ激辛を無効化。相手にどうぞしたらそこで終了。`,
    );
    g.message = `${nameOf(g, player)}がお水を用意したよ。このターン自分でいただく一品だけ無効化。相手にどうぞしたら、お水はそこで終わりだね。`;
  }
  g.cardPlayedThisTurn = true;
  g.lastEvent = "card";
  return null;
}

// ---------- in-memory rooms + handlers ----------

interface Room { code: string; state: GameState; updatedAt: number }
const rooms = new Map<string, Room>();

const okWith = (g: GameState, code: string, you: PlayerIndex): Envelope => ({
  ok: true, error: null, code, token: null, state: project(g, code, you),
});

function bump(room: Room) {
  room.state.version += 1;
  room.updatedAt = Date.now();
}

async function withRoom(
  code: string,
  token: string,
  fn: (room: Room, g: GameState, you: PlayerIndex) => Envelope,
): Promise<Envelope> {
  const room = rooms.get(String(code ?? "").toUpperCase());
  if (!room) return fail("そのコードの部屋が見つからないよ。");
  const you = await authenticate(room.state, String(token ?? ""));
  if (you === null) return fail("この部屋のプレイヤーとして確認できなかったよ。");
  const player = room.state.players[you];
  if (player) player.lastSeenAt = Date.now();
  room.updatedAt = Date.now();
  return fn(room, room.state, you);
}

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

export const handlers: Record<string, (args: Args) => Promise<Envelope>> = {
  async createroom(args) {
    // Opportunistic cleanup of rooms nobody has touched in a day.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [code, room] of rooms) if (room.updatedAt < cutoff) rooms.delete(code);
    const token = makeToken();
    const g: GameState = {
      phase: "waiting",
      players: [{
        name: sanitizeName(str(args.name), "プレイヤー1"),
        tokenHash: await hashToken(token),
        lastSeenAt: Date.now(),
        left: false,
      }],
      turn: 0, round: 1, roundStarter: 0, matchStarter: 0,
      cups: [], lives: [START_LIVES, START_LIVES], points: [0, 0],
      hands: [[], []], knowledge: [{}, {}], shield: [false, false],
      skipOpponent: false, cardPlayedThisTurn: false, drinksThisRound: 0,
      lastCupId: null, revealStage: 0, resetStage: 0,
      lastSpicy: false, lastOpeningSpicy: false,
      pendingWinner: null, winner: null,
      message: "相手の入室を待ってるよ。部屋コードを伝えてね。",
      log: [], spiceNonce: 0, rematchVotes: [false, false],
      matchWins: [0, 0], lastEvent: "none", version: 1,
    };
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = makeCode();
      if (rooms.has(code)) continue;
      rooms.set(code, { code, state: g, updatedAt: Date.now() });
      return { ok: true, error: null, code, token, state: project(g, code, 0) };
    }
    return fail("部屋を作れなかったよ。もう一度試してね。");
  },

  async joinroom(args) {
    const code = str(args.code).toUpperCase();
    const room = rooms.get(code);
    if (!room) return fail("そのコードの部屋が見つからないよ。コードを確認してね。");
    const g = room.state;
    if (g.phase !== "waiting" || g.players.length >= 2) {
      return fail("その部屋はもう対戦中だよ。別のコードを確認してね。");
    }
    const token = makeToken();
    let name = sanitizeName(str(args.name), "プレイヤー2");
    if (name === g.players[0]?.name) name = `${name}2`.slice(0, 10);
    g.players.push({ name, tokenHash: await hashToken(token), lastSeenAt: Date.now(), left: false });
    startMatch(g, 0, false);
    g.lastEvent = "join";
    bump(room);
    return { ok: true, error: null, code, token, state: project(g, code, 1) };
  },

  async getstate(args) {
    return withRoom(str(args.code), str(args.token), (room, g, you) => okWith(g, room.code, you));
  },

  async playcard(args) {
    return withRoom(str(args.code), str(args.token), (room, g, you) => {
      if (g.phase !== "play" || g.turn !== you) {
        return { ...okWith(g, room.code, you), ok: false, error: "今はカードを使えないよ。" };
      }
      if (g.cardPlayedThisTurn) {
        return { ...okWith(g, room.code, you), ok: false, error: "トリックカードは1ターンに1枚までだよ。" };
      }
      const card = str(args.card) as CardType;
      if (!CARD_POOL.includes(card)) {
        return { ...okWith(g, room.code, you), ok: false, error: "そのカードは使えないよ。" };
      }
      const cupId = typeof args.cupId === "number" ? args.cupId : undefined;
      const error = applyCard(g, you, card, cupId);
      if (error) return { ...okWith(g, room.code, you), ok: false, error };
      bump(room);
      return okWith(g, room.code, you);
    });
  },

  async drink(args) {
    return withRoom(str(args.code), str(args.token), (room, g, you) => {
      if (g.phase !== "play" || g.turn !== you) {
        return { ...okWith(g, room.code, you), ok: false, error: "今はあなたの番じゃないよ。" };
      }
      const cup = g.cups.find((c) => c.id === args.cupId);
      if (!cup || cup.state !== "full") {
        return { ...okWith(g, room.code, you), ok: false, error: "その品はもうないよ。" };
      }
      applyDrink(g, you, cup.id, args.drinker === "opponent" ? other(you) : you);
      bump(room);
      return okWith(g, room.code, you);
    });
  },

  async advance(args) {
    return withRoom(str(args.code), str(args.token), (room, g, you) => {
      if (g.version !== args.expectedVersion) return okWith(g, room.code, you);
      if (g.phase === "reveal") {
        if (g.revealStage < 3) { g.revealStage += 1; g.lastEvent = "none"; }
        else resolveAfterReveal(g);
        bump(room);
      } else if (g.phase === "roundEnd") {
        if (g.resetStage < 2) { g.resetStage += 1; g.lastEvent = "none"; }
        else startNextRound(g);
        bump(room);
      }
      return okWith(g, room.code, you);
    });
  },

  async rematch(args) {
    return withRoom(str(args.code), str(args.token), (room, g, you) => {
      if (g.phase !== "matchEnd") {
        return { ...okWith(g, room.code, you), ok: false, error: "対戦が終わってからだよ。" };
      }
      if (g.players[other(you)]?.left) {
        return { ...okWith(g, room.code, you), ok: false, error: "相手は退店したよ。新しい部屋を作ってね。" };
      }
      g.rematchVotes[you] = true;
      if (g.rematchVotes[0] && g.rematchVotes[1]) {
        startMatch(g, other(g.matchStarter), true);
      } else {
        g.message = `${nameOf(g, you)}はもう一回やりたいみたい。${nameOf(g, other(you))}、どうする？`;
        g.lastEvent = "none";
      }
      bump(room);
      return okWith(g, room.code, you);
    });
  },

  async leaveroom(args) {
    return withRoom(str(args.code), str(args.token), (room, g, you) => {
      if (g.phase === "waiting") {
        rooms.delete(room.code);
        return { ok: true, error: null, code: room.code, token: null, state: null };
      }
      const player = g.players[you];
      if (player) player.left = true;
      if (g.phase === "play" || g.phase === "reveal" || g.phase === "roundEnd") {
        const winner = other(you);
        g.winner = winner;
        g.matchWins[winner] += 1;
        g.phase = "matchEnd";
        g.rematchVotes = [false, false];
        g.message = `${nameOf(g, you)}が退店したので、${nameOf(g, winner)}の勝ちだね。`;
        appendLog(g, "system", `対戦終了。${nameOf(g, you)}が退店し、${nameOf(g, winner)}の勝ち。`);
        g.lastEvent = "leave";
      } else {
        g.message = `${nameOf(g, you)}が退店したよ。`;
        g.lastEvent = "leave";
      }
      if (g.players.every((p) => p.left)) {
        rooms.delete(room.code);
        return { ok: true, error: null, code: room.code, token: null, state: null };
      }
      bump(room);
      return { ok: true, error: null, code: room.code, token: null, state: null };
    });
  },
};
