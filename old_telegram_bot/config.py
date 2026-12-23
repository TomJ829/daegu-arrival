"""환경 변수와 공통 설정."""
import os
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from dotenv import load_dotenv

ROOT = Path(__file__).parent
# PC에 같은 이름의 오래된 환경 변수가 있어도 .env 값을 쓴다.
load_dotenv(ROOT / ".env", override=True)

KST = ZoneInfo("Asia/Seoul")
# 프로젝트가 OneDrive 안에 있으면 동기화가 DB를 잠글 수 있어 로컬 폴더에 둔다.
STATE_DIR = Path(os.environ.get("BOT_STATE_DIR") or Path(os.environ.get("LOCALAPPDATA", ROOT)) / "daegu-transit-bot")


def now_kst() -> datetime:
    return datetime.now(KST)


def allowed_chat_ids() -> set[int]:
    return {int(x) for x in os.environ.get("ALLOWED_CHAT_IDS", "").split(",") if x.strip()}
