// 간단한 질문은 AI를 기다리지 않고 바로 고르기 화면을 연다. 확실하지 않으면 null을 돌려주고 AI에게 맡긴다.
const WHEN = "(?:(?:은|는|이|가)?\\s*(?:지금\\s*)?(?:언제\\s*(?:와|옴|오나|와요|오나요|도착해|도착하나요|도착)?|몇\\s*분\\s*(?:뒤|후|남았어)?(?:에)?\\s*(?:와|도착해)?|도착\\s*(?:시간|정보)?)\\s*(?:알려\\s*줘)?|\\s*알려\\s*줘)?\\s*[?？!.~]*";
const BUS = new RegExp(`^((?:급행|순환|동구|북구|수성|달서|달성|성서|가창|칠곡|팔공|군위)?\\s*\\d{1,4}(?:-\\d+)?)\\s*(?:번\\s*(?:버스)?|버스)${WHEN}$`);
const BUS_ONLY = new RegExp(`^버스${WHEN}$`);
const SUBWAY = new RegExp(`^(?:대구\\s+)?(?:[1-3]호선\\s*)?(?:(\\S+?)역\\s*(?:에서)?\\s*)?(?:[1-3]호선\\s*)?(지하철|열차)?${WHEN}$`);

const HISTORY = /^(?:(?:내|지난|과거|예전|이전|설정한|설정했던)\s*)*알림\s*(?:설정\s*)?(?:기록|내역|목록|이력)(?:을|를|이|은)?\s*(?:좀\s*)?(?:보여\s*줘|보고\s*싶어|볼래|알려\s*줘|있어)?(?:요)?\s*[?？!.~]*$/;

const TO = /^(\S+?)역\s*(?:으로|까지|에)\s*(?:가는\s*)?(?:(?:지하철|열차)(?:\s.*)?|가고\s*싶어.*|가려고.*|갈래.*)?[?？!.~]*$/;

const ROUTE = /^(.{1,20}?)에서\s*(.{1,20}?)(으로|로|까지|에)?\s*(?:가고\s*싶|가려고|가려면|갈래|가는\s*(?:길|방법|법)|어떻게\s*가|길\s*(?:을\s*)?(?:찾|알려))/;
/** "로" 앞 글자에 ㄹ이 아닌 받침이 있으면 조사가 아니라 이름의 끝이다. 예: 동성로 */
const isParticle = (before) => { const final = (before.charCodeAt(before.length - 1) - 0xac00) % 28; return final === 0 || final === 8; };

/** "대구역에서 동성로로 가고 싶어". 시간이나 탈것을 말하면 AI에게 맡긴다. */
function askRoute(question) {
  if (/\d|시까지|오전|오후|아침|저녁|내일|모레|요일|버스|지하철|열차/.test(question)) return null;
  const found = question.match(ROUTE);
  if (!found) return null;
  const [, from, to, particle] = found.map((s) => s?.trim());
  const name = particle === "로" && !isParticle(to) ? `${to}로` : to;
  return { kind: "route", from: /^(여기|현재\s*위치|지금\s*(있는\s*곳|위치))$/.test(from) ? "현재 위치" : from, to: name };
}

const BOTH = /^(.{2,20}?)(으로|로|까지|에)?\s*(?:가는|갈\s*수\s*있는)\s*(?:버스\S{0,3}\s*(?:지하철|열차)|(?:지하철|열차)\S{0,3}\s*버스|대중\s*교통)/;
const WAY = /^(.{2,20}?)(으로|로|까지|에)?\s*(?:가는\s*(?:길|방법|법)|가고\s*싶|가려면|어떻게\s*가)|^(.{2,20}?)(으로|로|까지)\s*(?:가는\s*)?길\s*(?:을\s*)?(?:찾|알려)/;

/** "수성못으로 가는 버스나 지하철 보여줘", "수성못 어떻게 가?". 출발지를 말하지 않았으니 내 위치에서 찾는다. */
function askTrip(question, pattern) {
  if (/에서|\d|시까지|오전|오후|아침|저녁|내일|모레|요일|매일|마다|말고|빼고|알림/.test(question)) return null;
  const found = question.match(pattern), name = (found?.[1] ?? found?.[3])?.trim(), particle = found?.[2] ?? found?.[4];
  if (!name || /^(어디|거기|여기|저기|우리\s*집|회사|학교|빨리|빠르게|제일.*|가장.*)$|버스|지하철|열차/.test(name)) return null;
  return { kind: "route", from: "현재 위치", to: particle === "로" && !isParticle(name) ? `${name}로` : name };
}

/** "대구역으로 가는 버스가 뭐가 있을까?". 시각이나 출발지까지 말하면 AI에게 맡긴다. */
function askBuses(question) {
  const found = question.match(/^(.{1,20}?)(으로|로|까지|에)?\s*(?:가는|갈\s*수\s*있는)\s*버스([^\d]{0,20})$/);
  if (!found || /에서|^(어디|거기|여기|집|회사)$/.test(found[1]) || /매일|마다|까지|말고/.test(found[3])) return null;
  const name = found[1].trim();
  return { kind: "bus", to: found[2] === "로" && !isParticle(name) ? `${name}로` : name };
}

/** "타셨어요?"에 대한 짧은 대답이면 true나 false, 아니면 null */
export function answer(text) {
  const plain = text.replace(/[\s.!~ㅠㅜ]/g, "");
  if (/^(아니(요|오)?|아뇨|ㄴㄴ|노)?(못탔(어|어요|다|음|습니다)|안탔(어|어요|다|음)|놓쳤(어|어요|다|음|습니다))$|^(아니(요|오)?|아뇨|ㄴㄴ)$/.test(plain)) return false;
  return /^(네|넵|응|어|예|ㅇㅇ)?(탔(어|어요|다|음|습니다))$|^(네|넵|응|예|ㅇㅇ)$/.test(plain) ? true : null;
}

/** 바로 연 화면에 대한 답. 채팅 기록에 남긴다. */
export function describe({ kind, route_no, station, to, from }) {
  if (kind === "history") return "알림 기록을 화면에 띄웠어요.";
  if (kind === "route") return `${from}에서 ${to}까지 가는 길을 화면에 띄웠어요.`;
  if (kind === "bus") return to ? `${to}까지 가는 버스를 화면에 띄웠어요.` : route_no ? `${route_no}번 버스예요. 화면에서 정류소를 골라 주세요.` : "화면에서 버스를 골라 주세요.";
  return to ? `${to}역까지 가는 지하철이에요. 화면에서 타는 역을 골라 주세요.` : station ? `${station}역 지하철을 화면에 띄웠어요.` : "화면에서 역을 골라 주세요.";
}

/** 말한 이름과 맞는 장소. 글자가 순서대로 들어 있으면 같은 곳으로 본다(대구공항 → 대구국제공항). 없으면 null. */
export function samePlace(places, name) {
  const plain = (text) => text.replace(/\s/g, ""), wanted = plain(name);
  const matches = (text) => { let at = -1; return [...wanted].every((c) => (at = text.indexOf(c, at + 1)) >= 0); };
  const same = places.find((p) => plain(p.name) === wanted);
  if (!same && places.filter((p) => { const n = plain(p.name); return n.startsWith(wanted) && n.endsWith("캠퍼스"); }).length > 1) return null; // 캠퍼스가 여럿이면 고르게 한다.
  return same ?? (places[0] && matches(plain(places[0].name)) ? places[0] : null);
}

export function quick(text, isStation) {
  const question = text.trim(), bus = question.match(BUS);
  if (HISTORY.test(question)) return { kind: "history" };
  if (bus) return { kind: "bus", route_no: bus[1].replace(/\s/g, "") };
  if (BUS_ONLY.test(question)) return { kind: "bus" };
  const both = askTrip(question, BOTH);
  if (both) return both;
  const buses = askBuses(question);
  if (buses) return buses;
  const to = question.match(TO);
  if (to) return isStation(to[1]) ? { kind: "subway", to: to[1] } : null;
  const route = askRoute(question) ?? askTrip(question, WAY);
  if (route) return route;
  const subway = question.match(SUBWAY);
  if (!subway || (!subway[1] && !subway[2])) return null;
  if (!subway[1]) return { kind: "subway" };
  return isStation(subway[1]) ? { kind: "subway", station: subway[1] } : null;
}
