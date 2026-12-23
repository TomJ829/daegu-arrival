// 대구버스정보시스템 오픈API (공공데이터포털 15139134).
// 공식 문서에 응답 필드가 없어 2026-12-23의 실제 응답에 맞췄다. 형식이 달라지면 추측하지 않고 오류를 낸다.
import { hedged } from "./hedge.ts";
import { type Repo, UserError } from "./types.ts";

const BASE_URL = "https://apis.data.go.kr/6270000/dbmsapi02";
const MAX_AGE = 7 * 24 * 3_600_000; // 노선은 자주 바뀌지 않고, 전체 목록(3MB)을 받는 데 몇 초가 걸린다.
const NOT_DEPARTED = "기점출발예정";
const ENDED = 100_000; // 운행이 끝난 노선은 arrTime이 100001로 온다.

export type BusArrival = {
  routeNo: string; direction: string; state: string;
  minutes: number | null; // 아직 기점을 떠나지 않은 버스는 null
  vehicle: string; location: string;
  variant: string; // 노선 갈래의 ID. 번호가 같아도 가는 길이 다를 수 있다.
};
export type RouteStop = { id: string; name: string; dir: string; x: number; y: number };
export type BusPosition = { stop_id: string; dir: string; vehicle: string };
type Route = { id: string; no: string; note: string };
export type Stop = { stop_id: string; stop_name: string; next_stop: string };
// deno-lint-ignore no-explicit-any
type Json = any;

const badFormat = (detail: string) => new UserError(`버스 API 응답 형식이 예상과 다릅니다 (${detail}).`, 502);
const asList = (value: Json): Json[] => value == null || value === "" ? [] : Array.isArray(value) ? value : [value];
const squash = (text: string) => text.replace(/\s/g, "");

function field(item: Json, key: string): string {
  if (item == null || typeof item !== "object" || !(key in item)) throw badFormat(`'${key}' 없음`);
  return String(item[key] ?? "").trim();
}

function items(payload: Json): Json {
  const code = payload?.header?.resultCode;
  if (code == null) throw badFormat("header 없음");
  if (!["0000", "00", "0"].includes(String(code))) throw new UserError(`버스 API가 오류를 돌려줬습니다 (코드 ${code}).`, 502);
  return payload.body?.items || [];
}

export function parseArrivals(payload: Json): BusArrival[] {
  const found = asList(items(payload)).flatMap((group) => asList(group?.arrList ?? group)).filter((a) => !(Number(a?.arrTime) >= ENDED)).map((a): BusArrival => {
    const state = field(a, "arrState"), seconds = Number.parseInt(field(a, "arrTime"), 10);
    return {
      routeNo: field(a, "routeNo"), direction: String(a.moveDir ?? ""), state,
      // "전전"이어도 8분 넘게 걸리기도 하므로 표현이 아니라 arrTime(초)을 쓴다.
      minutes: state === NOT_DEPARTED || Number.isNaN(seconds) ? null : seconds / 60,
      vehicle: String(a.vhcNo2 ?? ""), location: String(a.bsNm ?? ""), variant: String(a.routeId ?? ""),
    };
  });
  return found.sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || 0);
}

export class BusClient {
  #key: string;
  #repo: Pick<Repo, "getCache" | "setCache">;
  #fetch: typeof fetch;

  constructor(key: string, repo: Pick<Repo, "getCache" | "setCache">, fetcher: typeof fetch = fetch) {
    // 포털은 인코딩/디코딩 키를 둘 다 준다. 어느 쪽을 넣어도 되게 맞춘다.
    this.#key = key.includes("%") ? decodeURIComponent(key.trim()) : key.trim();
    this.#repo = repo;
    this.#fetch = fetcher;
  }

  async #get(operation: string, params: Record<string, string> = {}): Promise<Json> {
    if (!this.#key) throw new UserError("버스 인증키가 설정되지 않았습니다.", 500);
    const query = new URLSearchParams({ serviceKey: this.#key, ...params });
    let status: number, text: string;
    try {
      [status, text] = await hedged(async (signal): Promise<[number, string]> => {
        const response = await this.#fetch(`${BASE_URL}/${operation}?${query}`, { headers: { "accept-language": "ko-KR,ko" }, signal }); // 없으면 정류소와 상태를 영어로 준다.
        return [response.status, await response.text()];
      }, operation === "getBasic02" ? 4000 : 1000, operation === "getBasic02" ? 15_000 : 8_000); // 노선 목록은 커서 원래 오래 걸린다.
    } catch {
      throw new UserError("버스 정보 서버에 연결하지 못했습니다.", 502); // 원래 오류에는 인증키가 든 URL이 있다.
    }
    if (text.slice(0, 1000).includes("SERVICE_KEY")) throw new UserError("버스 인증키가 올바르지 않습니다.", 502);
    if (status !== 200) throw new UserError(`버스 API 오류입니다 (HTTP ${status}).`, 502);
    try {
      return JSON.parse(text);
    } catch {
      throw badFormat("JSON이 아님");
    }
  }

  async #routes(): Promise<Route[]> {
    const cached = await this.#repo.getCache<{ routes: Route[] }>("bus_basic", MAX_AGE);
    if (cached) return cached.routes;
    const old = await this.#repo.getCache<{ routes: Route[] }>("bus_basic", 30 * MAX_AGE), fresh = this.#loadRoutes();
    if (!old) return await fresh;
    const update = fresh.catch((error) => console.error("노선 목록 갱신 실패:", error.message)); // 지난 목록으로 먼저 답하고 새 목록은 뒤에서 받는다.
    (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(update);
    return old.routes;
  }

  async #loadRoutes(): Promise<Route[]> {
    const routes = asList(items(await this.#get("getBasic02")).route)
      .map((r): Route => ({ id: field(r, "routeId"), no: field(r, "routeNo"), note: String(r.routeNote ?? "").trim() }));
    if (!routes.length) throw badFormat("노선 목록 없음");
    await this.#repo.setCache("bus_basic", { routes });
    return routes;
  }

  /** 번호가 같은 노선의 갈래. 기본 노선(설명이 없는 것)이 먼저 온다. */
  async variants(routeNo: string): Promise<Route[]> {
    const wanted = squash(routeNo), found = (await this.#routes()).filter((r) => squash(r.no) === wanted);
    if (!found.length) throw new UserError(`${routeNo}번은 현재 대구 버스 노선 목록에 없습니다. 번호를 다시 확인해 주세요.`);
    return found.sort((a, b) => Number(!!a.note) - Number(!!b.note));
  }

  /** 노선의 정류소를 방향별 운행 순서로 준다. */
  async routeStops(routeId: string): Promise<RouteStop[]> {
    const key = `bus_stops:${routeId}`, cached = await this.#repo.getCache<RouteStop[]>(key, MAX_AGE);
    if (cached) return cached;
    const stops = asList(items(await this.#get("getBs02", { routeId }))).map((s) => ({
      seq: Number(s.seq) || 0,
      stop: { id: field(s, "bsId"), name: field(s, "bsNm"), dir: String(s.moveDir ?? ""), x: Number(s.xPos) || 0, y: Number(s.yPos) || 0 },
    })).sort((a, b) => a.stop.dir.localeCompare(b.stop.dir) || a.seq - b.seq).map(({ stop }) => stop);
    if (stops.length) await this.#repo.setCache(key, stops);
    return stops;
  }

  /** 노선이 지나는 정류소 중 이름이 맞는 것. 같은 이름은 다음 정류소로 방향을 구분한다. */
  async findStops(routeNo: string, name: string): Promise<Stop[]> {
    const wanted = squash(name), found = new Map<string, Stop>();
    for (const stops of await Promise.all((await this.variants(routeNo)).map(({ id }) => this.routeStops(id)))) {
      stops.forEach((stop, i) => {
        if (!squash(stop.name).includes(wanted)) return;
        const next = stops[i + 1], next_stop = next && next.dir === stop.dir ? next.name : "(종점)";
        // 노선 갈래에 따라 종점이기도 한 정류소는 이어지는 쪽을 보여준다.
        if (!found.has(stop.id) || found.get(stop.id)!.next_stop === "(종점)") found.set(stop.id, { stop_id: stop.id, stop_name: stop.name, next_stop });
      });
    }
    // "대구역"을 찾을 때 "동대구역"보다 "대구역앞"이 먼저 오게 한다.
    const rank = (s: Stop) => squash(s.stop_name).startsWith(wanted) ? 0 : 1;
    return [...found.values()].sort((a, b) => rank(a) - rank(b));
  }

  /** 운행 중인 버스가 마지막으로 도착한 정류소 */
  async positions(routeId: string): Promise<BusPosition[]> {
    return asList(items(await this.#get("getPos02", { routeId }))).map((b) => ({ stop_id: field(b, "bsId"), dir: String(b.moveDir ?? ""), vehicle: String(b.vhcNo2 ?? "") }));
  }

  /** 정류소에 올 모든 노선의 버스. 노선마다 따로 묻지 않아 하루 조회 한도를 아낀다. */
  async stopArrivals(stopId: string): Promise<BusArrival[]> {
    return parseArrivals(await this.#get("getRealtime02", { bsId: stopId }));
  }

  async arrivals(stopId: string, routeNo: string): Promise<BusArrival[]> {
    return parseArrivals(await this.#get("getRealtime02", { bsId: stopId, routeNo })).filter((a) => a.routeNo === routeNo);
  }
}
