"""无需模型或网络的服务状态机测试。运行：python -m unittest discover -s research -p 'test_*.py'"""
import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from crew_service import JobRunner, JobStore, make_handler
from http.server import ThreadingHTTPServer


def make_server(store, runner, token="test-service-token-at-least-32-characters"):
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(store, runner, token))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class CrewServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = JobStore(Path(self.tmp.name) / "jobs.sqlite")
        self.runner = JobRunner(self.store, run=lambda j, p, c: "## 模拟 Crew 输出\n\n证据待核验")
        self.server = make_server(self.store, self.runner)
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.runner.stop_event.set(); self.store.close(); self.tmp.cleanup()

    def req(self, method, path, body=None, token="test-service-token-at-least-32-characters"):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_requires_token_and_health_is_public(self):
        self.assertEqual(urllib.request.urlopen(self.base + "/healthz", timeout=5).status, 200)
        self.assertEqual(self.req("GET", "/v1/jobs/notfound", token="wrong")[0], 401)
        self.assertEqual(self.req("POST", "/v1/jobs", {"id": "job-12345678", "code": "600519.SH", "name": "贵州茅台"}, token="wrong")[0], 401)

    def test_rejects_invalid_code_and_never_creates_job(self):
        status, _ = self.req("POST", "/v1/jobs", {"id": "job-12345678", "code": "600519", "name": "x"})
        self.assertEqual(status, 400)
        self.assertIsNone(self.store.get("job-12345678"))

    def test_job_success_and_idempotent_submit(self):
        job = {"id": "job-12345678", "code": "600519.SH", "name": "贵州茅台"}
        self.assertEqual(self.req("POST", "/v1/jobs", job)[0], 202)
        self.assertEqual(self.req("POST", "/v1/jobs", job)[0], 200)  # 不重复启动
        self.runner.execute(self.store.get(job["id"]))
        status, result = self.req("GET", "/v1/jobs/job-12345678")
        self.assertEqual(status, 200)
        self.assertEqual(result["job"]["status"], "succeeded")
        self.assertIn("模拟 Crew 输出", result["job"]["report"])
        self.assertEqual(result["job"]["attempt"], 0)  # 直接 execute 不 claim；loop 增加 attempt

    def test_restart_does_not_retry_uncertain_running_job(self):
        self.assertTrue(self.store.create("job-interrupted1", "600519.SH", "贵州茅台"))
        self.store.update("job-interrupted1", status="running")
        restarted = JobStore(Path(self.tmp.name) / "jobs.sqlite")
        job = restarted.get("job-interrupted1")
        self.assertEqual(job["status"], "failed")
        self.assertIn("不自动重试", job["error"])
        restarted.close()

    def test_cancel_queued_job_before_model(self):
        job = {"id": "job-cancel1234", "code": "600519.SH", "name": "贵州茅台"}
        self.req("POST", "/v1/jobs", job)
        self.assertEqual(self.req("POST", "/v1/jobs/job-cancel1234/cancel", {})[0], 200)
        self.assertEqual(self.store.get(job["id"])["status"], "cancelled")
        self.assertIsNone(self.store.claim_next())

    def test_empty_output_is_failure_and_not_success(self):
        runner = JobRunner(self.store, run=lambda j, p, c: "")
        self.store.create("job-empty1234", "600519.SH", "贵州茅台")
        runner.execute(self.store.get("job-empty1234"))
        self.assertEqual(self.store.get("job-empty1234")["status"], "failed")

    def test_runner_loop_success(self):
        self.runner.start()
        self.store.create("job-loop123456", "600519.SH", "贵州茅台")
        for _ in range(60):
            if self.store.get("job-loop123456")["status"] == "succeeded": break
            time.sleep(0.05)
        self.assertEqual(self.store.get("job-loop123456")["status"], "succeeded")

    def test_reports_redact_configured_api_key(self):
        old = __import__("os").environ.get("OPENAI_API_KEY")
        __import__("os").environ["OPENAI_API_KEY"] = "sk-test-secret-value"
        try:
            def fail(*a): raise RuntimeError("provider rejected sk-test-secret-value")
            JobRunner(self.store, run=fail).execute({"id": "job-redact1234", "code": "600519.SH", "name": "x", "progress": []})
            self.assertNotIn("sk-test-secret-value", json.dumps(self.store.get("job-redact1234"), ensure_ascii=False))
        finally:
            if old is None: __import__("os").environ.pop("OPENAI_API_KEY", None)
            else: __import__("os").environ["OPENAI_API_KEY"] = old


if __name__ == "__main__":
    unittest.main()
