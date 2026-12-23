"""텔레그램 봇 실행 파일: python bot.py"""
import asyncio
import logging
import os

from telegram import Update
from telegram.constants import ChatAction
from telegram.ext import Application, CommandHandler, ContextTypes, MessageHandler, filters

from agent import AgentError, TransitAgent, make_client
from alerts import AlertService
from bus import BusClient
from config import STATE_DIR, allowed_chat_ids, now_kst
from store import Store
from tools import Toolbox

log = logging.getLogger(__name__)

HELP = """대구 버스와 지하철 도착 시간을 알려드려요.

예시
· 대구역에서 하양행 언제 와?
· 401번 버스 언제 와?

도착 7, 5, 3, 1분 전에 다시 알려드립니다. (지하철은 시간표 기준)
/alerts 예약된 알림 보기
/cancel 알림 모두 취소"""


def build() -> Application:
    token = os.environ.get("TELEGRAM_BOT_TOKEN")
    if not token:
        raise SystemExit(".env에 TELEGRAM_BOT_TOKEN을 넣어 주세요.")
    allowed = allowed_chat_ids()
    store = Store(STATE_DIR / "bot.db")
    bus = BusClient(STATE_DIR)

    async def on_start(app: Application) -> None:
        app.bot_data["alert_task"] = asyncio.create_task(alerts.run())

    async def on_stop(app: Application) -> None:
        if task := app.bot_data.get("alert_task"):
            task.cancel()
        await bus.http.aclose()

    app = Application.builder().token(token).post_init(on_start).post_shutdown(on_stop).build()
    alerts = AlertService(store, bus, lambda chat_id, text: app.bot.send_message(chat_id, text), now_kst)
    agent = TransitAgent(make_client(), Toolbox(store, bus, alerts))

    async def start(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        chat_id = update.effective_chat.id
        if chat_id in allowed:
            await update.effective_message.reply_text(HELP)
        else:
            await update.effective_message.reply_text(
                f"이 채팅의 ID는 {chat_id}입니다. 봇 주인이 .env의 ALLOWED_CHAT_IDS에 추가하고 봇을 다시 켜면 쓸 수 있습니다.")

    async def show_alerts(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        rows = store.alerts(update.effective_chat.id)
        await update.effective_message.reply_text(
            "\n".join(f"· {a['label']}: {', '.join(map(str, a['pending']))}분 전" for a in rows) or "예약된 알림이 없습니다.")

    async def cancel(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        count = store.cancel_alerts(update.effective_chat.id)
        await update.effective_message.reply_text(f"알림 {count}개를 취소했습니다." if count else "예약된 알림이 없습니다.")

    async def chat(update: Update, _: ContextTypes.DEFAULT_TYPE) -> None:
        message = update.effective_message
        await message.chat.send_action(ChatAction.TYPING)
        try:
            await agent.ask(update.effective_chat.id, message.text, message.reply_text)
        except AgentError as error:
            await message.reply_text(str(error))

    async def on_error(_: object, context: ContextTypes.DEFAULT_TYPE) -> None:
        log.error("처리 중 오류", exc_info=context.error)

    mine = filters.Chat(allowed, allow_empty=True)
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("alerts", show_alerts, filters=mine))
    app.add_handler(CommandHandler("cancel", cancel, filters=mine))
    app.add_handler(MessageHandler(mine & filters.TEXT & ~filters.COMMAND & filters.UpdateType.MESSAGE, chat, block=False))
    app.add_error_handler(on_error)
    return app


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # 요청 URL에 봇 토큰과 인증키가 들어 있으므로 HTTP 로그를 끈다.
    for name in ("httpx", "httpx2", "httpcore", "httpcore2"):
        logging.getLogger(name).setLevel(logging.WARNING)
    build().run_polling(allowed_updates=[Update.MESSAGE])


if __name__ == "__main__":
    main()
