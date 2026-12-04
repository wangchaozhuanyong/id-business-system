import importlib.util
import json
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("cdc", HERE / "recharge_cdc.py")
cdc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cdc)


class CommittedRows(unittest.TestCase):
    def test_approval_commit_emits_only_invalidation(self):
        tx = cdc.Transaction()
        tx.rows("task_logs", [{"after_values": {"job_key": "job1", "message": "等待商家确认付款，请勿重复提交 [private]"}}])
        event = tx.event("fixture", {"position": 42})
        self.assertTrue(event["paymentApprovalChanged"])
        self.assertNotIn("private", json.dumps(event))
        self.assertNotIn("message", event)

    def test_only_safe_identifiers_leave_transaction(self):
        transaction = cdc.Transaction()
        transaction.rows("task_logs", [{"before_values": {"job_key": "before", "session_payload": "private"},
                                        "after_values": {"job_key": "after", "card_number": "private"}}])
        transaction.rows("billing_records", [{"values": {"secret_field": "private"}}])
        event = transaction.event("source", {"file": "binlog.000001", "position": 400})
        self.assertEqual(event["jobs"], ["after", "before"])
        self.assertTrue(event["reconcile"])
        self.assertNotIn("private", json.dumps(event))
        self.assertEqual(event, transaction.event("source", {"file": "binlog.000001", "position": 400}))
        self.assertNotEqual(event["receipt"], transaction.event("source", {"file": "binlog.000001", "position": 401})["receipt"])

    def test_bootstrap_noop_requires_expected_schema_innodb_and_no_atomic_ddl_xid(self):
        statement = "CREATE TABLE IF NOT EXISTS `task_logs` (id INT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
        fields = {"schema": b"isolated_events", "error_code": 0, "query": statement}
        self.assertTrue(cdc.repeated_bootstrap_create(SimpleNamespace(**fields), "isolated_events"))
        for changes in (
            {"ddl_xid": 18}, {"schema": b"other"}, {"error_code": 1050},
            {"query": statement + " AS SELECT 1"}, {"query": statement.replace("InnoDB", "MyISAM")},
            {"query": statement + " /*!50100 PARTITION BY HASH(id) */"},
        ):
            with self.subTest(changes=changes):
                self.assertFalse(cdc.repeated_bootstrap_create(SimpleNamespace(**(fields | changes)), "isolated_events"))

    def test_missing_metadata_and_oversized_transactions_fail_closed(self):
        with self.assertRaises(cdc.Unavailable):
            cdc.Transaction().rows("task_logs", [{"values": {"UNKNOWN_COL0": "job"}}])
        with self.assertRaises(cdc.Unavailable):
            cdc.Transaction().rows("task_logs", [{"values": {"job_key": "job-" + str(i)}} for i in range(513)])

    def test_resume_never_replaces_an_existing_invalid_checkpoint(self):
        runtime = HERE.parents[1] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as directory:
            target = Path(directory) / "checkpoint.json"
            current = {"file": "binlog.000002", "position": 420}
            original = {"file": "binlog.000001", "position": 30}
            logs = {"binlog.000001": 40, "binlog.000002": 422}
            resume = lambda: cdc.load_or_start_checkpoint(target, "uuid", "business", logs, current)
            first = resume()
            self.assertFalse(first["snapshotDone"])
            saved = {**first, "snapshotDone": True, "position": original, "opaque": "unchanged"}
            cdc.save_checkpoint(target, saved)
            before = target.read_bytes()
            self.assertEqual(resume(), saved)
            self.assertEqual(target.read_bytes(), before)
            for payload, reason in [
                ("null", "checkpoint_invalid"), ("{}", "checkpoint_invalid"), ("{", "checkpoint_invalid"),
                (json.dumps(saved | {"snapshotDone": 1}), "checkpoint_invalid"),
                (json.dumps(saved | {"position": {"file": "binlog.000001", "position": 30.0}}), "checkpoint_invalid"),
                (json.dumps(saved | {"source": "other"}), "checkpoint_source_mismatch"),
                (json.dumps(saved | {"database": "other"}), "checkpoint_source_mismatch"),
                (json.dumps(saved | {"position": {"file": "purged", "position": 4}}), "checkpoint_no_longer_available"),
                (json.dumps(saved | {"position": {"file": "binlog.000001", "position": 41}}), "checkpoint_no_longer_available"),
            ]:
                with self.subTest(payload=payload):
                    target.write_text(payload)
                    with self.assertRaisesRegex(cdc.Unavailable, reason):
                        resume()
                    self.assertEqual(target.read_text(), payload)

    def test_only_fixed_review_reasons_leave_the_subscriber(self):
        for error, expected, code in (
            (cdc.Unavailable("checkpoint_source_mismatch"), "sync_reader_source_changed", 2),
            (cdc.Unavailable("schema_or_statement_event_requires_review"), "sync_reader_statement", 2),
            (cdc.Unavailable("task_identity_unavailable"), "sync_reader_row_metadata", 2),
            (RuntimeError(1142, "private"), "sync_reader_permission", 2),
            (RuntimeError(2006, "private"), None, 1),
            (cdc.Unavailable("private"), None, 2),
            (cdc.Unavailable("event_not_acknowledged"), None, 1),
        ):
            output = StringIO()
            with redirect_stderr(output):
                self.assertEqual(cdc.report_failure(error), code)
            lines = output.getvalue().splitlines()
            self.assertEqual(lines[:-1], ["recharge_event_subscriber_reason=" + expected] if expected else [])
            self.assertEqual(lines[-1], "recharge_event_subscriber_review_required" if code == 2
                             else "recharge_event_subscriber_unavailable")
            self.assertNotIn("private", output.getvalue())

    def test_checkpoint_atomically_replaces_private_metadata_without_business_rows(self):
        runtime = HERE.parents[1] / ".runtime"
        runtime.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as directory:
            target = Path(directory) / "checkpoint.json"
            cdc.save_checkpoint(target, {"position": 4})
            self.assertEqual(cdc.private_json(target), {"position": 4})
            cdc.save_checkpoint(target, {"position": 28})
            self.assertEqual(cdc.private_json(target), {"position": 28})
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            target.chmod(0o644)
            with self.assertRaises(cdc.Unavailable):
                cdc.private_json(target)


if __name__ == "__main__":
    unittest.main()
