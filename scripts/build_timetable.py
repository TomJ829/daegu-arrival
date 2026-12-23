"""data/의 1~3호선 CSV를 웹 챗봇용 시간표로 바꾼다: .venv\\Scripts\\python scripts\\build_timetable.py

시간표가 개정되면 CSV를 새로 받아 실행하고, node scripts/build_web.mjs로 화면에도 옮긴 뒤 함수를 다시 배포한다.
"""
import csv
import json
import re
from pathlib import Path

import holidays

ROOT = Path(__file__).parent.parent
OUT = ROOT / "supabase/functions/_shared/timetable.ts"
WEB = ROOT / "web/stations.js"
LINES = ("1", "2", "3")
KINDS = ("평일", "토요일", "휴일")
HOLIDAY_YEARS = range(2026, 2031)


def clean(raw: str) -> str:
    name = re.sub(r"\d+$", "", re.sub(r"\(.*?\)|\s", "", raw))
    return name[:-1] if name.endswith("역") else name


def seconds(text: str) -> int:
    h, m, s = map(int, text.split(":"))
    value = h * 3600 + m * 60 + s
    return value + 86400 if value < 4 * 3600 else value  # 새벽 열차는 전날 운행분


def read(filename: str):
    header, *rows = csv.reader((ROOT / "data" / filename).read_bytes().decode("cp949").splitlines())
    for kind in KINDS:
        day = [r for r in rows if r[0].startswith(kind)]
        if not day:
            raise SystemExit(f"{filename}: {kind} 시간표가 없습니다")
        for col in range(3, len(header)):
            times: dict[str, int] = {}
            for row in day:
                if header[col].strip() and row[col].strip():
                    name, value = clean(row[1]), seconds(row[col])
                    # 상선 평일 파일은 도착/출발 표기가 뒤바뀌어 있어 이른 쪽을 도착으로 본다.
                    times[name] = min(times.get(name, value), value)
            if len(times) > 1:
                yield kind, header[col].strip(), sorted(times.items(), key=lambda x: x[1])


def line_source(line: str) -> tuple[list[str], int, str]:
    parsed = [run for way in ("down", "up") for run in read(f"line{line}_{way}.csv")]
    stations = [name for name, _ in max((stops for _, _, stops in parsed), key=len)]
    # 역 간 소요 시간은 몇 가지가 반복되므로 따로 모으고, 열차에는 출발 시각과 번호만 적는다.
    patterns: list[list[int]] = []
    runs = {kind: [] for kind in KINDS}
    for kind, number, stops in parsed:
        index = [stations.index(name) for name, _ in stops]
        step = index[1] - index[0]
        if abs(step) != 1 or index != list(range(index[0], index[0] + step * len(index), step)):
            raise SystemExit(f"{line}호선 {kind} {number} 열차의 역 순서가 이상합니다")
        gaps = [b[1] - a[1] for a, b in zip(stops, stops[1:])]
        if gaps not in patterns:
            patterns.append(gaps)
        runs[kind].append(f"{number},{index[0]},{step},{stops[0][1]},{patterns.index(gaps)}")
    source = "\n".join([
        f'  "{line}": line("{" ".join(stations)}", [', *(f"    {json.dumps(p, separators=(',', ':'))}," for p in patterns), "  ], {",
        *(f'    "{kind}": "{" ".join(items)}",' for kind, items in runs.items()), "  }),"])
    return stations, len(parsed), source


def main() -> None:
    built = {line: line_source(line) for line in LINES}
    days = [d.isoformat() for d in sorted(holidays.KR(years=HOLIDAY_YEARS))]
    OUT.write_text("\n".join([
        "// scripts/build_timetable.py가 만든 파일. 직접 고치지 않는다.",
        "export type Run = [trainNo: string, first: number, step: number, arrive: number[]];",
        "export type Line = { stations: string[]; runs: Record<string, Run[]> };",
        f"export const lastHolidayYear = {HOLIDAY_YEARS[-1]};",
        f'export const holidays = new Set("{" ".join(days)}".split(" "));',
        "",
        "/** patterns: 역 간 소요 시간(초). kinds의 항목: 열차번호,첫 역,방향,첫 역 시각(초),소요 시간 번호 */",
        "function line(names: string, patterns: number[][], kinds: Record<string, string>): Line {",
        "  const parse = (item: string): Run => {",
        '    const [trainNo, ...rest] = item.split(","), [first, step, start, pattern] = rest.map(Number);',
        "    let at = start;",
        "    return [trainNo, first, step, [start, ...patterns[pattern].map((gap) => at += gap)]];",
        "  };",
        '  const runs = Object.entries(kinds).map(([kind, text]) => [kind, text.split(" ").map(parse)]);',
        '  return { stations: names.split(" "), runs: Object.fromEntries(runs) };',
        "}",
        "",
        "export const lines: Record<string, Line> = {", *(source for _, _, source in built.values()), "};", ""]), "utf-8", newline="\n")
    WEB.write_text("// scripts/build_timetable.py가 만든 파일. 직접 고치지 않는다.\nexport const LINES = {\n" + "".join(
        f'  {line}: "{" ".join(stations)}".split(" "),\n' for line, (stations, _, _) in built.items()) + "};\n", "utf-8", newline="\n")
    for line, (stations, trains, _) in built.items():
        print(f"{line}호선: 역 {len(stations)}개, 열차 {trains}편")
    print(f"공휴일 {len(days)}일, {OUT.name} {OUT.stat().st_size}바이트")


if __name__ == "__main__":
    main()
