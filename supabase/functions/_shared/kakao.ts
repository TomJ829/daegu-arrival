// 카카오맵 장소 검색과 대중교통 길찾기. 결과는 저장하지 않는다.
// https://developers.kakao.com/docs/ko/kakaomap/rest-api (2026-12-23 문서 기준)
import { hedged } from "./hedge.ts";
import { UserError } from "./types.ts";

const BASE_URL = "https://dapi.kakao.com/v2";
const AREA = [128.28, 35.6, 128.97, 36.33]; // 대구 버스가 다니는 범위: 서, 남, 동, 북
const MAX_ROUTES = 6;

export type Point = { x: number; y: number };
export type Place = Point & { name: string; address: string; category: string };
export type Step = {
  type: "WALKING" | "BUS" | "SUBWAY"; minutes: number; meters: number;
  stops: string[]; vehicles: string[]; start: Point | null; end: Point | null;
  path: [number, number][]; // 지도에 그릴 길 [경도, 위도]
};
export type Route = { minutes: number; transfers: number; fare: number | null; steps: Step[] };
// deno-lint-ignore no-explicit-any
type Json = any;

const badFormat = () => new UserError("길찾기 응답 형식이 예상과 다릅니다.", 502);
const point = (p: Json): Point | null => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? { x: p[0], y: p[1] } : null;
const names = (list: Json): string[] => (Array.isArray(list) ? list : []).map((v) => String(v?.name ?? "").trim()).filter(Boolean);

/** 길 모양. 빼도 선이 3m 넘게 어긋나지 않는 점만 뺀다(Douglas-Peucker). 소수점 다섯 자리는 약 1m다. */
function thin(points: Json[], most = 3): [number, number][] {
  const good: [number, number][] = points.filter(point), keep = new Set([0, good.length - 1]), todo = [[0, good.length - 1]];
  const flat = good.map(([x, y]) => [x * 90_200, y * 110_950]); // 대구에서 1도의 길이(m)
  while (todo.length) {
    const [a, b] = todo.pop()!, [ax, ay] = flat[a] ?? [], dx = (flat[b]?.[0] ?? 0) - ax, dy = (flat[b]?.[1] ?? 0) - ay, size = dx * dx + dy * dy;
    let far = most, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = flat[i][0] - ax, py = flat[i][1] - ay, t = size ? Math.min(1, Math.max(0, (px * dx + py * dy) / size)) : 0;
      const off = Math.hypot(px - t * dx, py - t * dy);
      if (off > far) { far = off; at = i; }
    }
    if (at > 0) { keep.add(at); todo.push([a, at], [at, b]); }
  }
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  return good.filter((_, i) => keep.has(i)).map(([x, y]) => [round(x), round(y)]);
}

function parseStep(step: Json): Step {
  const p = step?.properties, points = step?.path?.points ?? [];
  if (!["WALKING", "BUS", "SUBWAY"].includes(p?.type) || !Number.isFinite(p.time)) throw badFormat();
  return {
    type: p.type, minutes: p.time / 60, meters: Number(p.distance) || 0,
    stops: names(p.stops),
    vehicles: [...new Set(names(p.vehicles).map((n) => n.replace(/\(.*?\)/g, "").trim()))], // "101", "101(휴일)"처럼 갈래마다 따로 온다.
    start: point(points[0]), end: point(points.at(-1)), path: thin(Array.isArray(points) ? points : []),
  };
}

export function parseRoutes(payload: Json): { routes: Route[]; url: string } {
  switch (payload?.status) {
    case "OK": break;
    case "EQUAL_POINTS": throw new UserError("출발지와 도착지가 같습니다.");
    case "STARTNODES_NULL": throw new UserError("출발지 가까이에 정류소나 역이 없습니다.");
    case "ENDNODES_NULL": throw new UserError("도착지 가까이에 정류소나 역이 없습니다.");
    case "NO_RESULTS": throw new UserError("대중교통으로 가는 길을 찾지 못했습니다. 가까운 곳이면 걸어가는 편이 빠를 수 있습니다.");
    default: throw badFormat();
  }
  if (!Array.isArray(payload.routes)) throw badFormat();
  const routes = payload.routes.slice(0, MAX_ROUTES).map(({ properties: p, steps }: Json): Route => {
    if (!Number.isFinite(p?.totalTime) || !Array.isArray(steps)) throw badFormat();
    return { minutes: p.totalTime / 60, transfers: Number(p.transfers) || 0, fare: Number.isFinite(p.fare?.value) ? p.fare.value : null, steps: steps.map(parseStep) };
  });
  const url = String(payload.properties?.landingURL ?? "");
  return { routes, url: url.startsWith("https://map.kakao.com/") ? url : "" };
}

export class KakaoClient {
  #key: string;
  #fetch: typeof fetch;

  constructor(key: string, fetcher: typeof fetch = fetch) {
    this.#key = key.trim();
    this.#fetch = fetcher;
  }

  async #get(path: string, params: Record<string, string>): Promise<Json> {
    if (!this.#key) throw new UserError("길찾기 키가 아직 설정되지 않았습니다.", 503);
    let status: number, body: Json;
    try {
      [status, body] = await hedged(async (signal): Promise<[number, Json]> => {
        const response = await this.#fetch(`${BASE_URL}/${path}?${new URLSearchParams(params)}`, { headers: { authorization: `KakaoAK ${this.#key}` }, signal });
        const text = await response.text();
        try { return [response.status, JSON.parse(text)]; } catch { return [response.status, null]; }
      }, 1000, 8_000);
    } catch {
      throw new UserError("길찾기 서버에 연결하지 못했습니다.", 502);
    }
    if (status === 200) return body;
    console.error("카카오 오류:", status, body?.code, body?.errorType, body?.msg ?? body?.message);
    if (status === 429 || body?.code === -10) throw new UserError("오늘 쓸 수 있는 길찾기 횟수를 모두 썼습니다. 내일 다시 이용해 주세요.", 429);
    if (status === 401 || status === 403) throw new UserError("길찾기 키가 올바르지 않거나 카카오맵 사용 설정이 꺼져 있습니다.", 502);
    throw new UserError(`길찾기 서버 오류입니다 (HTTP ${status}).`, 502);
  }

  /** 대구 안의 장소. 이름으로 없으면 주소로 찾는다. */
  async places(query: string): Promise<Place[]> {
    const [west, south, east, north] = AREA;
    const parse = (d: Json): Place => ({
      name: String(d.place_name ?? d.address_name ?? ""), address: String(d.road_address_name || d.address_name || ""),
      category: String(d.category_group_name ?? ""), x: Number(d.x), y: Number(d.y),
    });
    const inside = (p: Place) => p.name && p.x >= west && p.x <= east && p.y >= south && p.y <= north;
    const search = async (kind: string, extra = {}) => {
      const { documents } = await this.#get(`local/search/${kind}.json`, { query, size: "10", ...extra }) ?? {};
      if (!Array.isArray(documents)) throw badFormat();
      return documents.map(parse).filter(inside);
    };
    const found = await search("keyword", { rect: AREA.join(",") });
    return found.length ? found : await search("address");
  }

  /** 걷는 길의 모양. 길을 찾지 못하면 빈 목록 */
  async walk(from: Point, to: Point): Promise<{ path: [number, number][] }> {
    const found = await this.#get("routing/walk", { start_x: `${from.x}`, start_y: `${from.y}`, end_x: `${to.x}`, end_y: `${to.y}` });
    if (found?.status !== "OK") return { path: [] };
    const list = (v: Json): Json[] => Array.isArray(v) ? v : [];
    return { path: thin(list(found.route?.legs).flatMap((l) => list(l?.steps)).flatMap((s) => list(s?.path?.points))) };
  }

  async routes(from: Point, to: Point) {
    return parseRoutes(await this.#get("routing/publictraffic", { start_x: `${from.x}`, start_y: `${from.y}`, end_x: `${to.x}`, end_y: `${to.y}` }));
  }
}
