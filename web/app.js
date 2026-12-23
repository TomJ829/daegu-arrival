import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm";
import { SUPABASE_KEY, SUPABASE_URL, VAPID_PUBLIC_KEY } from "./config.js";
import { icon } from "./icons.js";
import { linesOf } from "./map.js";
import { createPicker, recentStations } from "./picker.js";
import { clock, daysText, rideLabel } from "./lib/routine.js";
import { kstTime, nextArrivals } from "./lib/subway.js";
import { ANSWER, when } from "./lib/trip.js";
import { answer, describe, quick } from "./quick.js";
import { hasMap } from "./route-map.js";
import { forgetPlaces } from "./route-picker.js";
import { loadRoutes } from "./routes.js";

const $ = (id) => document.getElementById(id);
const db = createClient(SUPABASE_URL, SUPABASE_KEY);
const wide = matchMedia("(min-width: 1080px)"); // PC에서는 고르는 화면과 챗봇을 나란히 놓는다.
const THRESHOLDS = [7, 5, 3, 1];

let userId = null, lastId = 0, channel = null, loading = Promise.resolve(), favorites = [], rides = [], routines = [];

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props); // textContent만 쓰므로 메시지가 HTML로 실행되지 않는다.
  node.append(...children);
  return node;
}

// 대화
function bubble(role, text, at) {
  $("log").querySelector(".empty")?.remove();
  const node = element("div", { className: `message ${role}` }, element("p", { textContent: text }));
  if (at) node.append(element("time", { textContent: new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" }) }));
  $("log").append(node);
  $("log").scrollTop = $("log").scrollHeight;
  return node;
}

let reopen = null;
const quickPicker = (text) => quick(text, (name) => linesOf(name).length > 0);

/** 아직 보지 못한 메시지와 현재 알림을 가져온다. 겹쳐 불려도 순서대로 처리해 같은 메시지를 두 번 그리지 않는다. */
function refresh() {
  return loading = loading.then(async () => {
    const forUser = userId;
    if (!forUser) return;
    let query = db.from("transit_messages").select("id, role, content, created_at").order("id", { ascending: false }).limit(50);
    if (lastId) query = query.gt("id", lastId);
    const [messages, alerts] = await Promise.all([query, db.from("transit_alerts").select("id, kind, label, data, pending").order("id")]);
    if (forUser !== userId) return;
    if (messages.error || alerts.error) return notice("서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
    if (lastId && $("chat").hidden && messages.data.some((m) => m.role === "bot") && !messages.data.some((m) => m.role === "user")) $("unread").hidden = false;
    for (const m of messages.data.reverse()) {
      if (m.role === "user") $("log").querySelector(".pending")?.remove();
      const waiting = $("log").querySelector(".waiting");
      const node = bubble(m.role, m.content, m.created_at);
      if (waiting && m.role === "user") waiting.before(node);
      if (m.role === "user") reopen = quickPicker(m.content);
      else if (reopen) { // 바로 답한 질문은 기록에서 그 화면을 다시 열 수 있다.
        const choice = reopen;
        reopen = null;
        node.querySelector("p").after(element("div", { className: "chips" }, element("button", { type: "button", textContent: "화면 다시 열기", onclick: () => openPicker(choice) })));
      }
      lastId = m.id;
    }
    if (!$("log").children.length) $("log").append(element("p", { className: "empty", textContent: "궁금한 것을 바로 물어보세요.\n\"대구역에서 하양행 언제 와?\"\n\"내일 9시까지 대구역에서 수성못 가야 해\"\n\"알림 다 취소해줘\"" }));
    showAlerts(alerts.data);
    clearTimeout(alertTimer); // 남은 시간을 새로 보여준다. 버스는 서버가 30초마다 확인해 적어 둔다.
    if (alerts.data.length) alertTimer = setTimeout(() => document.visibilityState === "visible" && refresh(), 30_000);
  }).catch((error) => console.error(error));
}

let alertTimer;
/** 기록된 도착 시각이나 마지막으로 확인한 시간으로 남은 분을 계산한다. */
function remaining({ kind, data }) {
  if (data.asked) return "도착했어요";
  if (data.seek) return "다음 버스를 찾는 중";
  const minutes = kind === "subway" ? (data.at - Date.now()) / 60_000 : data.last;
  return Number.isFinite(minutes) ? minutes < 1 ? "곧 도착" : `약 ${Math.floor(minutes)}분 뒤 · ${kstTime(Date.now() + minutes * 60_000)}` : "";
}

/** 여정 알림에서 지금 무엇을 할 때인지 */
function tripStatus({ trip, stage, depart, i, off, told, target, left, end }) {
  const now = Date.now(), arrive = end ? `${when(end, now)}쯤 도착 예상` : "";
  if (stage === "wait") return { badge: "예약", left: `${when(depart, now)} 출발`, note: `${when(trip.arrive_by, now)} 약속 · ${arrive}` };
  const leg = trip.legs[i], last = trip.legs[i - 1], suffix = (l) => l.kind === "subway" ? "역" : "";
  if (i > 0 && !told) return { badge: "타고 가는 중", left: `${when(off, now)}쯤 내리기`, note: `${last.to}${suffix(last)}에서 내리세요 · ${arrive}`, riding: true };
  const minutes = target && (target.at - now) / 60_000;
  return { badge: leg.kind === "bus" ? "실시간 정보" : "시간표 기준", live: leg.kind === "bus", left: !target ? "차를 찾는 중" : minutes < 1 ? "곧 도착" : `약 ${Math.floor(minutes)}분 뒤 · ${kstTime(target.at)}`,
    note: `${leg.from}${suffix(leg)}에서 ${target?.name ?? "타기"} · ${arrive}`, pending: target ? left : null };
}

/** 탔는지 묻고 대답을 기다리는 중인지 */
const isAsking = ({ kind, data }) => { const at = kind === "trip" ? data.ask : data.asked; return Boolean(at) && Date.now() < at + ANSWER; };
let asking = null; // 채팅으로 "탔어"라고 대답할 알림

async function answerBoarding(id, boarded) {
  await pick("boarding", { id, boarded }).then(({ message }) => { if ($("chat").hidden) toast(message); /* 챗봇이 열려 있으면 대화에 나온다. */ notice(""); }, (error) => { notice(error.message); if (!$("chat").hidden) bubble("failed", error.message); });
  await refresh();
}
function boardingButtons({ id }) {
  const buttons = [["탔어요", true], ["못 탔어요", false]].map(([textContent, boarded]) => element("button", { type: "button", textContent, className: boarded ? "primary" : "", onclick: () => {
    buttons.forEach((b) => b.disabled = true);
    answerBoarding(id, boarded).finally(() => buttons.forEach((b) => b.disabled = false));
  } }));
  return element("div", { className: "boarding" }, ...buttons);
}

/** 길 모양은 커서 지도를 열 때만 받는다. */
async function openMap(id, button) {
  button.disabled = true;
  const { data, error } = await db.from("transit_alerts").select("map").eq("id", id).maybeSingle();
  button.disabled = false;
  if (error || !data?.map) return notice("지도를 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
  openPicker({ kind: "map", lines: data.map });
}

function showAlerts(alerts) {
  asking = alerts.findLast(isAsking) ?? null;
  $("chat-boarding").replaceChildren(...(asking ? [element("p", { textContent: `${asking.label} · 타셨어요?` }), boardingButtons(asking)] : []));
  $("alerts").replaceChildren(...alerts.map((alert) => {
    const cancel = element("button", { type: "button", textContent: "취소", ariaLabel: `${alert.label} 알림 취소` });
    cancel.onclick = async () => {
      cancel.disabled = true;
      const { error } = await db.from("transit_alerts").delete().eq("id", alert.id);
      if (error) notice("알림을 취소하지 못했습니다. 다시 눌러 주세요.");
      refresh();
    };
    const trip = alert.kind === "trip" ? tripStatus(alert.data) : null, ask = isAsking(alert), pending = ask ? null : trip ? trip.pending : alert.pending;
    const stops = (pending ? THRESHOLDS : []).map((t) => element("li", { className: pending.includes(t) ? "" : "done", textContent: `${t}분 전` }));
    const live = trip ? trip.live : alert.kind === "bus";
    const extra = trip ? [element("span", { className: "note", textContent: trip.note })] : [];
    if (trip && hasMap && alert.data.trip.map) extra.push(element("button", { type: "button", className: "on-map", textContent: "지도에서 길 보기", onclick: ({ target }) => openMap(alert.id, target) }));
    if (ask) extra.push(element("strong", { className: "asking", textContent: "타셨어요?" }), boardingButtons(alert));
    else if (trip?.riding) {
      const missed = element("button", { type: "button", className: "missed", textContent: "못 탔어요" });
      missed.onclick = async () => {
        missed.disabled = true;
        await answerBoarding(alert.id, false);
      };
      extra.push(missed);
    }
    return element("article", { className: "alert" },
      element("p", {}, element("span", { className: `badge ${live ? "live" : ""}`, textContent: trip?.badge ?? (live ? "실시간 정보" : "시간표 기준") }), element("span", { className: "left", textContent: trip?.left ?? remaining(alert) })),
      element("strong", { textContent: alert.label }), cancel, ...extra, ...(stops.length ? [element("ul", { className: "stops" }, ...stops)] : []));
  }));
}

/** 서버 함수를 부른다. 실패하면 사용자에게 보여줄 말이 담긴 오류를 던진다. */
async function callServer(name, body) {
  const { data, error } = await db.functions.invoke(name, { body });
  if (!error) return data;
  const reason = await error.context?.json?.().catch(() => null);
  throw new Error(reason?.error ?? "답변을 받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.");
}

const pick = (action, params) => callServer("pick", { action, ...params });
/** 알림 기록을 최신순으로. before가 있으면 그보다 오래된 것 */
async function loadHistory(before, limit) {
  let query = db.from("transit_history").select("id, kind, target, label, data, at, status, created_at").order("id", { ascending: false }).limit(limit);
  if (before) query = query.lt("id", before);
  const { data, error } = await query;
  if (error) throw new Error("기록을 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.");
  return data;
}
/** 끝난 기록 하나를, id가 없으면 끝난 기록을 모두 지운다. */
async function removeHistory(id) {
  const query = db.from("transit_history").delete(), { error } = await (id ? query.eq("id", id) : query.not("status", "is", null));
  if (error) throw new Error("지우지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
}
const openPicker = createPicker({
  element, wide, parent: $("app"), call: pick, loadHistory, removeHistory, favorites: () => favorites,
  onReserved: ({ message }) => { toast(message); refresh(); loadFavorites(); }, onClose: showRecent,
});

// 첫 화면
async function loadFavorites() {
  const forUser = userId, result = await pick("favorites").catch(() => null); // 못 받아도 고르는 데는 지장이 없다.
  if (!result || forUser !== userId) return;
  ({ favorites, rides = [], routines = [] } = result);
  showRecent();
}

const nextTrain = (ride) => { const at = nextArrivals(ride.station, Date.now() + 60_000, ride.to, 1)[0]?.at; return at ? `약 ${Math.floor((at - Date.now()) / 60_000)}분 뒤 · ${kstTime(at)}` : "운행 없음"; };

/** 자주 타는 차: 한 번 누르면 다음 차의 알림을 받는다. 버스는 조회 횟수를 아끼려고 누를 때 확인한다. */
function rideCard(ride) {
  const time = element("span", { className: "detail", textContent: ride.kind === "subway" ? nextTrain(ride) : "다음 버스를 바로 찾아 알려드려요" });
  if (ride.kind === "subway") time.dataset.ride = JSON.stringify(ride);
  const choice = ride.kind === "subway" ? { kind: "subway", station: ride.station, to: ride.to } : { kind: "bus", route_no: ride.route_no, stop_id: ride.stop_id };
  const reserve = element("button", { type: "button", className: "primary", textContent: "알림 받기", onclick: async () => {
    reserve.disabled = true;
    await pick("ride_alert", { ride }).then(({ message }) => { toast(message); refresh(); loadFavorites(); }, (error) => toast(error.message, "alert"));
    reserve.disabled = false;
  } });
  return element("li", { className: `ride ${ride.kind}` },
    element("button", { type: "button", className: "name", onclick: () => openPicker(choice) }, icon(ride.kind), element("span", {}, element("strong", { textContent: rideLabel(ride) }), time)),
    reserve, element("button", { type: "button", className: "daily", textContent: "매일", ariaLabel: `${rideLabel(ride)} 매일 알림 설정`, onclick: () => openPicker({ kind: "routine", ride }) }));
}
setInterval(() => document.querySelectorAll("#recent [data-ride]").forEach((node) => node.textContent = nextTrain(JSON.parse(node.dataset.ride))), 20_000);

function routineCard({ id, ride, minute, days }) {
  const remove = element("button", { type: "button", textContent: "지우기", ariaLabel: `${rideLabel(ride)} ${clock(minute)} 매일 알림 지우기`, onclick: async () => {
    remove.disabled = true;
    await pick("routine_remove", { id }).catch((error) => toast(error.message, "alert"));
    loadFavorites();
  } });
  return element("li", { className: "ride routine-row" }, element("span", { className: "name" }, icon("clock"), element("span", {}, element("strong", { textContent: `${daysText(days)} ${clock(minute)}` }), element("span", { className: "detail", textContent: rideLabel(ride) }))), remove);
}

/** 자주 타는 차와 매일 알림, 최근에 고른 곳 */
function showRecent() {
  const chip = (text, choice) => element("button", { type: "button", className: choice.kind, onclick: () => openPicker(choice) }, icon(choice.kind), text);
  const isRide = (kind, key, value) => rides.some((r) => r.kind === kind && r[key] === value);
  const chips = [...favorites.filter((f) => !isRide("bus", "route_no", f.route_no)).map((f) => chip(`${f.route_no}번 ${f.stop_name}`, { kind: "bus", route_no: f.route_no, stop_id: f.stop_id })),
    ...recentStations().filter((s) => !isRide("subway", "station", s)).map((station) => chip(`${station}역`, { kind: "subway", station }))];
  const list = (title, cards) => cards.length ? [element("h3", { textContent: title }), element("ul", { className: "rides" }, ...cards)] : [];
  $("recent").replaceChildren(...list("자주 타는 차", rides.map(rideCard)), ...list("매일 알림", routines.map(routineCard)), ...(chips.length ? [element("h3", { textContent: "최근에 고른 곳" }), element("div", { className: "chips" }, ...chips)] : []));
}

$("history").prepend(icon("clock"));
$("history").onclick = () => openPicker({ kind: "history" });
$("choices").onclick = (event) => {
  const button = event.target.closest("button");
  if (button) openPicker({ kind: button.dataset.kind });
};

let toastTimer;
function toast(text, mark = "check") {
  $("toast").replaceChildren(icon(mark), element("span", { textContent: text }));
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").hidden = true, 6000);
}

// 챗봇 창
function toggleChat(open) {
  $("chat").hidden = !open;
  $("chat-open").hidden = open;
  $("chat-open").setAttribute("aria-expanded", open);
  if (!open) return $("chat-open").focus();
  $("unread").hidden = $("toast").hidden = true;
  $("log").scrollTop = $("log").scrollHeight;
  $("question").focus();
}
/** 넓은 화면에서는 챗봇을 늘 열어 둔다. */
function placeChat() {
  $("chat").hidden = !wide.matches;
  $("chat-open").hidden = wide.matches;
  if (wide.matches) $("unread").hidden = true;
}
wide.addEventListener("change", placeChat);
$("chat-close").append(icon("close"));
/** 쉬던 챗봇 서버를 미리 깨워 첫 답이 늦지 않게 한다. */
const wakeChat = () => fetch(`${SUPABASE_URL}/functions/v1/chat`, { method: "OPTIONS" }).catch(() => {});
$("chat-open").onclick = () => { toggleChat(true); wakeChat(); };
$("chat-close").onclick = () => toggleChat(false);
$("chat").onkeydown = (event) => { if (event.key === "Escape" && !wide.matches) toggleChat(false); };

$("chat-clear").onclick = () => { $("clear-dialog").returnValue = ""; $("clear-dialog").showModal(); };
$("clear-dialog").onclose = async () => {
  if ($("clear-dialog").returnValue !== "clear") return;
  $("chat-clear").disabled = true;
  await loading;
  const { error } = await db.rpc("transit_clear_chat");
  $("chat-clear").disabled = false;
  if (error) return bubble("failed", "기록을 지우지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
  $("log").replaceChildren(); // 이미 본 번호(lastId)는 그대로 두어 지운 뒤에 온 메시지만 가져온다.
  toast("채팅 기록을 지웠어요.");
  refresh();
};

/** AI 없이 바로 답한 질문도 기록에 남긴다. 저장하지 못해도 이 화면에는 보여준다. */
async function note(question, reply) {
  const mine = bubble("user", question);
  mine.classList.add("pending");
  const saved = await pick("note", { question, reply }).catch(() => null);
  if (saved) return refresh();
  mine.classList.remove("pending");
  if (reply) bubble("bot", reply);
}

async function ask(question) {
  $("ask").querySelector("button").disabled = $("chat-clear").disabled = true;
  const mine = bubble("user", question);
  mine.classList.add("pending");
  const waiting = bubble("waiting", "확인하고 있어요…");
  const slow = setTimeout(() => { // 외부 서버가 늦을 때도 3초 안에 다음 할 일을 보여준다.
    const choose = (text, kind) => element("button", { type: "button", textContent: text, onclick: () => openPicker({ kind }) });
    waiting.querySelector("p").textContent = "조금 더 걸리고 있어요. 급하면 바로 골라 보세요.";
    waiting.append(element("div", { className: "chips" }, choose("버스", "bus"), choose("지하철", "subway"), choose("길찾기", "route")));
    $("log").scrollTop = $("log").scrollHeight;
  }, 2500);
  const answer = await callServer("chat", { message: question }).catch((error) => error);
  clearTimeout(slow);
  waiting.remove();
  if (answer.picker) openPicker(answer.picker);
  await refresh();
  if (answer instanceof Error) bubble("failed", answer.message);
  mine.classList.remove("pending");
  $("ask").querySelector("button").disabled = $("chat-clear").disabled = false;
}

$("ask").onsubmit = (event) => {
  event.preventDefault();
  const question = $("question").value.trim();
  if (!question || $("ask").querySelector("button").disabled) return;
  $("question").value = "";
  const boarded = asking && answer(question);
  if (typeof boarded === "boolean") {
    const { id } = asking;
    return void note(question).then(() => answerBoarding(id, boarded));
  }
  const choice = quickPicker(question);
  if (choice) { openPicker(choice); note(question, describe(choice)); }
  else ask(question);
};

function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = !text;
}

// 푸시 알림
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

async function setupPush() {
  if (!canPush) {
    return notice(isIos ? "아이폰에서 알림을 받으려면 공유 버튼 → '홈 화면에 추가'를 누르고, 홈 화면의 앱으로 열어 주세요."
      : "이 브라우저는 푸시 알림을 지원하지 않습니다. 알림은 이 화면에만 표시됩니다.");
  }
  if (Notification.permission === "denied") return notice("알림이 차단되어 있습니다. 브라우저 설정에서 이 사이트의 알림을 허용해 주세요.");
  if (Notification.permission === "granted") return subscribe();
  showPush(false);
}

function showPush(on) {
  $("push").hidden = false;
  $("push").disabled = on;
  $("push").querySelector("span").textContent = on ? "알림 켜짐" : "알림 켜기";
}

async function subscribe() {
  try {
    await navigator.serviceWorker.register("sw.js");
    const registration = await navigator.serviceWorker.ready;
    const options = { userVisibleOnly: true, applicationServerKey: VAPID_PUBLIC_KEY };
    const subscription = await registration.pushManager.subscribe(options).catch(async (error) => {
      const old = await registration.pushManager.getSubscription(); // 서버 키가 바뀌면 예전 등록을 지우고 다시 한다.
      if (!old) throw error;
      await old.unsubscribe();
      return registration.pushManager.subscribe(options);
    });
    const { endpoint, keys } = subscription.toJSON();
    const { error } = await db.rpc("transit_save_push", { p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth });
    if (error) throw error;
    showPush(true);
    notice("");
  } catch (error) {
    console.error(error);
    showPush(false);
    notice("알림을 켜지 못했습니다. '알림 켜기'를 다시 눌러 주세요.");
  }
}

$("push").onclick = async () => {
  if (await Notification.requestPermission() === "granted") return subscribe();
  notice("알림을 허용하지 않아, 알림은 이 화면에만 표시됩니다.");
};

// 푸시 알림의 "탔어요", "못 탔어요" 버튼. 앱이 열려 있으면 메시지로, 닫혀 있었으면 주소로 온다.
navigator.serviceWorker?.addEventListener("message", ({ data }) => { if (data?.boarding && userId) answerBoarding(data.boarding.id, data.boarding.boarded); });
function answerFromPush() {
  const found = location.hash.match(/^#boarding=(\d+):(yes|no)$/);
  if (!found) return;
  history.replaceState(null, "", location.pathname);
  answerBoarding(Number(found[1]), found[2] === "yes");
}

// 앱 설치. 설치할 수 있는 브라우저(안드로이드, PC의 Chrome과 Edge)만 이 이벤트를 보낸다. 아이폰은 '홈 화면에 추가'로 한다.
let installer = null;
const installButtons = document.querySelectorAll(".install"), showInstall = (on) => installButtons.forEach((b) => b.hidden = !on);
const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; // 설치한 앱으로 열었다.
$("get-app").hidden = installed;
$("get-app").querySelector("a").hidden = !/Android/.test(navigator.userAgent);
$("get-app").querySelector("p").hidden = !isIos;
addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installer = event;
  showInstall(true);
});
addEventListener("appinstalled", () => showInstall(false));
installButtons.forEach((button) => button.onclick = async () => {
  showInstall(false);
  await installer.prompt(); // 한 번만 쓸 수 있다. 취소하면 브라우저가 나중에 다시 알려준다.
});

// 로그인
$("login-form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target, button = form.querySelector(".primary");
  button.disabled = true;
  $("login-error").textContent = "";
  const { error } = await db.auth.signInWithPassword({ email: form.email.value.trim(), password: form.password.value });
  button.disabled = false;
  if (!error) return form.reset();
  $("login-error").textContent = error.code === "invalid_credentials" ? "이메일이나 비밀번호가 맞지 않습니다." : "로그인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.";
};

$("show-password").append(icon("eye"));
$("show-password").onclick = () => {
  const shown = $("password").type === "text";
  $("password").type = shown ? "password" : "text";
  $("show-password").setAttribute("aria-pressed", !shown);
};

$("logout").onclick = async () => {
  // 로그아웃한 기기로 알림이 계속 가지 않게 한다.
  const registration = canPush && await navigator.serviceWorker.getRegistration();
  const subscription = registration && await registration.pushManager.getSubscription();
  if (subscription) {
    await db.rpc("transit_remove_push", { p_endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  forgetPlaces(); // 찾아간 곳은 이 기기에만 있다. 다음 사람에게 보이지 않게 지운다.
  await db.auth.signOut({ scope: "local" });
};

function showUser(user) {
  if ((user?.id ?? null) === userId && !$("login").hidden === !user) return;
  userId = user?.id ?? null;
  lastId = 0;
  $("log").replaceChildren();
  $("alerts").replaceChildren();
  $("chat-boarding").replaceChildren();
  asking = null;
  notice("");
  $("login").hidden = !!user;
  $("top").hidden = $("app").hidden = $("logout").hidden = !user;
  $("unread").hidden = $("toast").hidden = true;
  clearTimeout(alertTimer);
  openPicker.close();
  placeChat();
  favorites = [];
  rides = [];
  routines = [];
  $("recent").replaceChildren();
  $("push").hidden = true;
  if (channel) db.removeChannel(channel);
  channel = null;
  if (!user) return;
  channel = db.channel("messages").on("postgres_changes",
    { event: "INSERT", schema: "public", table: "transit_messages", filter: `user_id=eq.${userId}` }, refresh).subscribe();
  refresh();
  answerFromPush();
  setupPush();
  showRecent();
  loadFavorites(); // 서버를 미리 깨워 두는 효과도 있다.
  loadRoutes().catch(() => {});
}

// 콜백 안에서 바로 다른 Supabase 호출을 하면 멈출 수 있어 한 박자 뒤에 처리한다.
db.auth.onAuthStateChange((_event, session) => setTimeout(() => showUser(session?.user), 0));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !userId) return;
  refresh();
  loadFavorites(); // 쉬던 서버를 미리 깨운다.
  wakeChat();
});
