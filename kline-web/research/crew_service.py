"""Kline 的可选 Python CrewAI 研究服务（stdlib HTTP + SQLite）。

这不是 Cloudflare Worker 免费层的运行时。它复用本仓库既有 Python CrewAI 适配，可由
本机或能运行 Python 的受控主机提供；不要直接暴露公网，应置于 TLS 网关后。

启动（需给 RESEARCH_SERVICE_TOKEN，绝不写进仓库）：
    python crew_service.py --host 127.0.0.1 --port 8090

模型调用由既有 stock_analysis_a_stock/.env 配置。服务只接受受令牌保护的内部任务，
失败不自动重跑，因为模型可能已被调用并计费。
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import re
import sqlite3
import sys
import threading
import time
import traceback
import urllib.parse
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parents[2]
ORIGINAL_SRC = ROOT / "stock_analysis_a_stock" / "src" / "a_stock_analysis"
CODE_RE = re.compile(r"^\d{6}\.(SH|SZ|BJ)$")
MAX_JOB_BYTES = 16_384


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class JobStore:
    """仅状态持久化，不存模型密钥。SQLite 访问由一个连接 + 锁串行化。"""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(str(path), check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("""CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL,
            status TEXT NOT NULL, stage TEXT, progress TEXT NOT NULL DEFAULT '[]',
            report TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            cancel_requested INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0
        )""")
        self.db.commit()
        # 进程重启时，运行中的模型可能已收到请求：不能盲目重发。
        with self.lock:
            self.db.execute("UPDATE jobs SET status='failed', error=?, updated_at=? WHERE status='running'",
                            ("服务中断；模型投递结果未知，不自动重试", utc_now()))
            self.db.commit()

    def create(self, job_id: str, code: str, name: str) -> bool:
        with self.lock:
            old = self.db.execute("SELECT id FROM jobs WHERE id=?", (job_id,)).fetchone()
            if old:
                return False
            now = utc_now()
            self.db.execute("INSERT INTO jobs(id,code,name,status,created_at,updated_at) VALUES (?,?,?,'queued',?,?)",
                            (job_id, code, name, now, now))
            self.db.commit()
            return True

    def update(self, job_id: str, **fields: object) -> None:
        if not fields:
            return
        fields["updated_at"] = utc_now()
        with self.lock:
            cols = ", ".join(f"{k}=?" for k in fields)
            self.db.execute(f"UPDATE jobs SET {cols} WHERE id=?", [*fields.values(), job_id])
            self.db.commit()

    def get(self, job_id: str) -> dict | None:
        with self.lock:
            row = self.db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
            if not row:
                return None
            out = dict(row)
            out["progress"] = json.loads(out.pop("progress") or "[]")
            out["cancel_requested"] = bool(out["cancel_requested"])
            return out

    def claim_next(self) -> dict | None:
        with self.lock:
            row = self.db.execute("SELECT * FROM jobs WHERE status='queued' AND cancel_requested=0 ORDER BY created_at LIMIT 1").fetchone()
            if not row:
                return None
            job_id = row["id"]
            cur = self.db.execute("UPDATE jobs SET status='running',stage='启动 CrewAI',attempt=attempt+1,updated_at=? WHERE id=? AND status='queued'", (utc_now(), job_id))
            self.db.commit()
            return self.get(job_id) if cur.rowcount == 1 else None

    def close(self) -> None:
        with self.lock:
            self.db.close()


def run_original_crew(job: dict, progress: Callable[[str, str, str], None], cancelled: Callable[[], bool]) -> str:
    """调用既有 Python 工作流，不用 Worker 的提示词模拟 CrewAI。"""
    if str(ORIGINAL_SRC) not in sys.path:
        sys.path.insert(0, str(ORIGINAL_SRC))
    # 既有项目从项目附近 .env 读取模型凭据；适配层不把密钥放进任务或报告。
    from dotenv import load_dotenv
    load_dotenv(ROOT / "stock_analysis_a_stock" / ".env")
    progress("preflight", "加载原始 CrewAI 工作流", "running")

    def before(kicker, inputs, **kwargs):  # crewAI 旧版回调签名兼容
        if cancelled():
            raise JobCancelled()
        progress("crew", "已进入 CrewAI，上一阶段完成/正在调用模型", "running")

    from crew import AStockAnalysisCrew
    inputs = {"company_name": job["name"], "stock_code": job["code"], "market": job["code"].split(".")[1]}
    progress("crew", "CrewAI 已启动（无自动重试）", "running")
    output = AStockAnalysisCrew().crew().kickoff(inputs=inputs)
    return str(output)


class JobCancelled(Exception):
    pass


class JobRunner:
    def __init__(self, store: JobStore, run: Callable = run_original_crew):
        self.store = store
        self.run = run
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None

    def start(self) -> None:
        self.thread = threading.Thread(target=self.loop, name="kline-crew-worker", daemon=True)
        self.thread.start()

    def loop(self) -> None:
        while not self.stop_event.is_set():
            job = self.store.claim_next()
            if not job:
                self.stop_event.wait(0.5)
                continue
            self.execute(job)

    def execute(self, job: dict) -> None:
        job_id = job["id"]
        state = {"progress": list(job.get("progress") or [])}

        def on_stage(stage: str, label: str, status: str) -> None:
            state["progress"].append({"stage": stage, "label": label, "status": status, "at": utc_now()})
            self.store.update(job_id, stage=label, progress=json.dumps(state["progress"], ensure_ascii=False))

        def was_cancelled() -> bool:
            fresh = self.store.get(job_id)
            return bool(fresh and fresh["cancel_requested"])

        try:
            if was_cancelled():
                self.store.update(job_id, status="cancelled", stage="已在启动前取消")
                return
            self.store.update(job_id, status="running")
            report = self.run(job, on_stage, was_cancelled)
            if not isinstance(report, str) or not report.strip():
                raise ValueError("Crew 输出为空")
            body = (f"# {job['name']}（{job['code']}）CrewAI 研报\n\n"
                    f"- 生成时间（UTC）：{utc_now()}\n"
                    f"- 来源：既有 Python CrewAI 顺序工作流（4 角色）\n"
                    f"- 模型：{os.getenv('OPENAI_MODEL_NAME', '未记录')}\n"
                    f"> 本报告由原 Python CrewAI 工作流生成。工具返回的数据依赖外部免费接口，未经人工逐项复核；仅供学习研究，不构成投资建议。\n\n---\n\n"
                    + report)
            on_stage("report", "报告已生成", "done")
            self.store.update(job_id, status="cancelled" if was_cancelled() else "succeeded", report=body,
                              stage="完成" if not was_cancelled() else "已取消（已有输出保留）", error=None)
        except JobCancelled:
            self.store.update(job_id, status="cancelled", stage="已取消")
        except Exception as exc:  # 不记录凭据/完整 prompt，只存故障类别。
            message = f"{type(exc).__name__}: {str(exc)[:300]}".replace(os.getenv("OPENAI_API_KEY", "NOT_SET"), "[redacted]")
            self.store.update(job_id, status="failed", stage="失败", error=message)


def make_handler(store: JobStore, runner: JobRunner, token: str, allowed_origins: set[str] | None = None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "KlineResearch/1.0"

        def log_message(self, fmt, *args):  # 不把任务输入或 token 写入默认请求日志。
            return

        def reply(self, status: int, body: dict):
            raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(raw)

        def authorized(self) -> bool:
            value = self.headers.get("Authorization", "")
            return value.startswith("Bearer ") and hmac.compare_digest(value[7:], token)

        def do_GET(self):
            path = urllib.parse.urlsplit(self.path).path
            if path == "/healthz":
                self.reply(200, {"ok": True, "service": "kline-crew-research"})
                return
            if not token or not self.authorized():
                self.reply(401, {"error": "unauthorized"})
                return
            if path.startswith("/v1/jobs/"):
                job = store.get(path.rsplit("/", 1)[-1])
                if not job:
                    self.reply(404, {"error": "not found"})
                    return
                self.reply(200, {"job": job})
                return
            self.reply(404, {"error": "not found"})

        def do_POST(self):
            path = urllib.parse.urlsplit(self.path).path
            if not token or not self.authorized():
                self.reply(401, {"error": "unauthorized"}) ; return
            if path == "/v1/jobs":
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    if size <= 0 or size > MAX_JOB_BYTES:
                        raise ValueError("body size")
                    body = json.loads(self.rfile.read(size))
                    if not isinstance(body, dict):
                        raise ValueError("body")
                    job_id, code, name = body.get("id"), body.get("code"), body.get("name")
                    if not isinstance(job_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", job_id):
                        raise ValueError("id")
                    if not isinstance(code, str) or not CODE_RE.fullmatch(code):
                        raise ValueError("code")
                    if not isinstance(name, str) or not name.strip() or len(name) > 60:
                        raise ValueError("name")
                    created = store.create(job_id, code, name.strip())
                    job = store.get(job_id)
                    self.reply(202 if created else 200, {"job": job})
                except (ValueError, json.JSONDecodeError):
                    self.reply(400, {"error": "invalid input"})
                except Exception:
                    self.reply(500, {"error": "internal"})
                return
            if path.startswith("/v1/jobs/") and path.endswith("/cancel"):
                job_id = path[len("/v1/jobs/"):-len("/cancel")]
                job = store.get(job_id)
                if not job:
                    self.reply(404, {"error": "not found"}); return
                store.update(job_id, cancel_requested=1)
                if job["status"] == "queued":
                    store.update(job_id, status="cancelled", stage="已取消")
                self.reply(200, {"ok": True, "note": "正在进行的模型调用结束后停止，不会自动重试"})
                return
            self.reply(404, {"error": "not found"})

    return Handler


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", default=int(os.getenv("PORT", "8090")), type=int)
    ap.add_argument("--db", default=str(Path(__file__).resolve().parent / "data" / "crew_jobs.sqlite"))
    args = ap.parse_args()
    token = os.getenv("RESEARCH_SERVICE_TOKEN", "")
    if len(token) < 32:
        print("RESEARCH_SERVICE_TOKEN must be at least 32 characters; refusing to start", file=sys.stderr)
        raise SystemExit(2)
    store = JobStore(Path(args.db)); runner = JobRunner(store); runner.start()
    server = ThreadingHTTPServer((args.host, args.port), make_handler(store, runner, token))
    print(f"Kline Python CrewAI research service listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close(); runner.stop_event.set(); store.close()


if __name__ == "__main__":
    main()
