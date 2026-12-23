"""버스 API 응답이 예상한 형식인지 확인한다: python check_bus_api.py 401 대구역"""
import asyncio
import json
import sys

from bus import BusClient, BusError
from config import ROOT, STATE_DIR


async def main(route_no: str, stop_name: str) -> None:
    folder = ROOT / "bus_api_samples"
    folder.mkdir(exist_ok=True)
    client = BusClient(STATE_DIR)
    original = client.get

    async def recording_get(operation: str, **params):
        payload = await original(operation, **params)
        text = json.dumps(payload, ensure_ascii=False, indent=1)
        (folder / f"{operation}.json").write_text(text, "utf-8")
        print(f"[{operation}] 저장함. 앞부분:\n{text[:500]}\n")
        return payload

    client.get = recording_get
    try:
        stops = await client.find_stops(route_no, stop_name)
        print("정류소:", *stops, sep="\n  ")
        for stop in stops[:2]:
            print(stop["stop_name"], stop["stop_id"], *await client.arrivals(stop["stop_id"], route_no), sep="\n  ")
    except BusError as error:
        raise SystemExit(f"실패: {error}")
    finally:
        await client.http.aclose()


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    asyncio.run(main(*sys.argv[1:]))
