"""Exercise the scheduled runner with temporary state and mocked external calls."""
import importlib.util
import json
import subprocess
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, patch
from zipfile import ZipFile


spec = importlib.util.spec_from_file_location(
    "geo_cycle", Path(__file__).resolve().parents[1] / "ops/codex-geo-cycle.py")
cycle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cycle)


class CycleTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.state = Path(temporary.name)
        self.enterContext(patch.object(cycle, "STATE", self.state))
        self.api = self.enterContext(patch.object(cycle, "read_api", return_value={"schedules": [], "runs": []}))
        self.enterContext(patch.object(cycle.subprocess, "run", side_effect=AssertionError("unexpected external command")))
        self.brand = self.state / "资料库.md"
        self.brand.write_text("# 公司资料\n\n## 已核实服务边界\n\n测试依据\n")
        self.enterContext(patch.object(cycle, "BRAND", self.brand))

    def time(self, hour, day=1, month=12):
        return datetime(2026, month, day, hour, tzinfo=cycle.BEIJING)

    def week_report(self, monday):
        coverage = [{"id": platform, "samples": 1} for platform in cycle.MONITOR_PLATFORMS]
        return {"start": monday.isoformat(), "end": (monday + timedelta(days=6)).isoformat(),
                "available": True, "source": "runs", "totalSamples": 100,
                "questions": [{"question": f"问题 {i}", "platforms": coverage} for i in range(20)]}

    def research_decision(self, report):
        first = date.fromisoformat(report["start"]) + timedelta(days=7)
        days = []
        for day in cycle.workweek(first):
            entry = {"file": f"{day}仓配核验.docx", "question": "如何判断该仓配服务是否可用？",
                     "evidence": [f"{self.brand}#已核实服务边界"]}
            days.append({"day": day.isoformat(), "direction": f"{day} 服务边界", "gap": "其他场景证据待补",
                         "baijiahao": [entry.copy()], "toutiao": [entry.copy()]})
        return {"sections": {name: label + "的分析" for name, label in cycle.REPORT_SECTIONS.items()},
                "platforms": {platform: "平台证据" for platform in cycle.MONITOR_PLATFORMS},
                "questions": [{"question": row["question"], "finding": "逐题依据"} for row in report["questions"]],
                "strategy": {"priorities": [{"title": "补证", "question": "问题 0", "action": "补齐原答出处",
                                             "measure": "下周同题复测"}], "comparison": "沿用原题", "days": days},
                "replacements": [], "reason": "同题保留"}

    def test_latest_week_avoids_partial_current_week_and_uses_only_saved_report(self):
        week = {"start": "2026-11-16", "available": True, "questions": [{"question": "示例"}]}
        self.api.side_effect = [{"weeks": [{"start": "2026-11-23"}, {"start": "2026-11-16"}]}, week]
        self.assertEqual(cycle.latest_week(date(2026, 11, 25)), {**week, "analysisCoverage": "partial"})
        self.assertEqual(self.api.call_args_list[1].args[0], "/api/monitor/weekly?week=2026-11-16")

    def test_complete_week_takes_priority_over_more_recent_trials(self):
        examples = {"start": "2026-11-23", "available": True, "totalSamples": 4, "questionCount": 2,
                    "questions": [{"question": "试采", "platforms": [{"id": "doubao", "samples": 2}]}]}
        coverage = [{"id": platform, "samples": 1} for platform in cycle.MONITOR_PLATFORMS]
        full = {"start": "2026-11-16", "available": True, "totalSamples": 102, "questions": [
            {"question": f"问题 {i}", "platforms": coverage} for i in range(20)]}
        self.api.side_effect = [{"weeks": [{"start": row["start"]} for row in (examples, full)]}, examples, full]
        result = cycle.latest_week(date(2026, 11, 30))
        self.assertEqual(result["start"], "2026-11-16")
        self.assertEqual(result["analysisCoverage"], "complete")
        self.assertEqual(result["newerPartial"]["totalSamples"], 4)

    def test_weekend_prepares_only_one_provisional_plan_when_new_report_waits(self):
        prior = self.state / "weeks/2026-11-16"
        prior.mkdir(parents=True)
        cycle.write_json(prior / "report.json", self.week_report(date(2026, 11, 16)))
        strategy = self.state / "strategy.json"
        fit = self.research_decision(self.week_report(date(2026, 11, 23)))
        priorities = [dict(fit["strategy"]["priorities"][0], title="已核实重点")]
        cycle.write_json(strategy, {"from": "2026-11-30", "priorities": priorities, "comparison": "保留已有对照"})
        with patch.object(cycle, "scheduled_week", return_value=(None, [], "本轮已完成 2/5 个平台")), \
             patch.object(cycle, "model_json", return_value=fit) as model, patch.object(cycle, "revise_questions") as revision:
            state, detail = cycle.research(date(2026, 11, 28), self.state)
            self.assertEqual(state, "waiting")
            self.assertIn("暂沿用 2026-11-16", detail)
            self.assertIn("准备下周逐日发稿清单", detail)
            self.assertEqual(cycle.research(date(2026, 11, 29), self.state, finalize=True)[0], "waiting")
            model.assert_called_once()
            revision.assert_not_called()
        ready = json.loads(strategy.read_text())
        self.assertEqual(ready["priorities"], priorities)
        self.assertEqual(ready["pendingWeek"], "2026-11-23")
        self.assertTrue(ready["provisional"])
        self.assertTrue(ready["basis"].startswith("2026-11-16 至 2026-11-22"))
        self.assertEqual(len(ready["days"]), 5)
        self.assertFalse((self.state / "weeks/2026-11-23/source.json").exists())
        self.assertEqual(json.loads((self.state / "week.json").read_text())["coverage"], "complete")

    def test_weekend_full_research_validates_all_questions_and_promotes_november_strategy_only(self):
        monday = date(2026, 11, 23)
        saturday = date(2026, 11, 28)
        sunday = date(2026, 11, 29)
        report = self.week_report(monday)
        report["round"] = {"scheduleId": cycle.MONITOR_SCHEDULE, "occurrence": 1795827600000}
        decision = self.research_decision(report)
        with patch.object(cycle, "scheduled_week", return_value=(report, [], "")), \
             patch.object(cycle, "research_signature", return_value="verified"), \
             patch.object(cycle, "model_json", return_value=decision) as model, \
             patch.object(cycle, "revise_questions") as revision:
            self.assertEqual(cycle.research(saturday, self.state)[0], "handled")
            self.assertFalse((self.state / "strategy.json").exists())
            self.assertEqual(cycle.research(sunday, self.state, finalize=True)[0], "handled")
            self.assertEqual(cycle.research(sunday, self.state, finalize=True)[0], "handled")
            self.assertEqual(model.call_count, 2)
            revision.assert_not_called()
        strategy = json.loads((self.state / "strategy.json").read_text())
        self.assertEqual((strategy["from"], strategy["to"]), ("2026-11-30", "2026-12-06"))
        self.assertEqual([row["day"] for row in strategy["days"]],
                         ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"])
        self.assertTrue((self.state / "weeks/2026-11-23/monitor-questions.json").is_file())
        analysis = (self.state / "weeks/2026-11-23/analysis.md").read_text()
        for label in cycle.REPORT_SECTIONS.values():
            self.assertIn(label, analysis)
        review = json.loads((self.state / "weeks/2026-11-23/report-review.json").read_text())
        self.assertEqual(review["occurrence"], report["round"]["occurrence"])
        self.assertEqual(len(review["rows"]), 33)
        self.assertEqual(sum(item[0] == "逐题" for item in review["rows"]), 20)
        for row in report["questions"]:
            self.assertIn(row["question"], analysis)

    def test_each_weekday_applies_saved_plan_without_paid_topic_selection(self):
        today = self.time(9, day=30, month=11).date()
        monday = today - timedelta(days=7)
        report = self.week_report(monday)
        verified = cycle.strategy_for(self.research_decision(report), monday, report)
        folder = self.state / "days" / today.isoformat()
        folder.mkdir(parents=True)
        with patch.object(cycle, "model_json") as model:
            self.assertIn("等待周末", cycle.choose_topics(today, folder))
            self.assertFalse((folder / "plan.json").exists())
            cycle.save_editorial_strategy(verified)
            self.assertIn("已载入周末已核定的计划", cycle.choose_topics(today, folder))
            self.assertIn("已有今天的选题计划", cycle.choose_topics(today, folder))
            model.assert_not_called()
        plan = json.loads((folder / "plan.json").read_text())
        self.assertEqual(plan, {key: verified["days"][0][key] for key in ("day", *cycle.PLATFORMS)})

    def test_late_verified_report_only_updates_days_that_have_not_started(self):
        monday = date(2026, 11, 23)
        report = self.week_report(monday)
        decision = self.research_decision(report)
        provisional = {**cycle.strategy_for(decision, monday, report), "provisional": True}
        cycle.save_editorial_strategy(provisional)
        today = date(2026, 11, 30)
        folder = self.state / "days/2026-11-30"
        folder.mkdir(parents=True)
        cycle.choose_topics(today, folder)
        old = (folder / "plan.json").read_text()
        for row in decision["strategy"]["days"]:
            row["direction"] = "采集后复核方向"
        cycle.save_editorial_strategy(cycle.strategy_for(decision, monday, report))
        updated = cycle.read_record(self.state / "strategy.json")
        self.assertFalse(updated.get("provisional"))
        self.assertEqual(updated["days"][0], provisional["days"][0])
        self.assertEqual(updated["days"][1]["direction"], "采集后复核方向")
        self.assertEqual((folder / "plan.json").read_text(), old)

    def test_weekly_plan_date_quota_and_source_validation(self):
        monday = date(2026, 11, 23)
        report = self.week_report(monday)
        def attempt(change, message):
            decision = self.research_decision(report)
            change(decision["strategy"]["days"])
            with self.assertRaisesRegex(cycle.CycleError, message):
                cycle.strategy_for(decision, monday, report)
        attempt(lambda days: days.reverse(), "周一至周五")
        attempt(lambda days: days[0]["baijiahao"].extend([{}] * 3), "超过篇数")
        attempt(lambda days: days[0].pop("gap"), "说明证据缺口")
        attempt(lambda days: days[0]["baijiahao"][0].update(evidence=[f"{self.brand}#虚构标题"]), "资料库中可核查")
        attempt(lambda days: days[0]["toutiao"][0].update(file="题" * 31 + ".docx"), "无效或跨日重复")

    def test_weekly_research_finds_raw_answers_from_completed_browser_runs(self):
        start = int(self.time(17, day=28, month=11).timestamp() * 1000)
        current = "03701794-3013-4a17-bdbd-7be048fc16d2"
        older = "03701794-3013-4a17-bdbd-7be048fc16d3"
        failed = "03701794-3013-4a17-bdbd-7be048fc16d4"
        for run_id in (current, older, failed):
            raw = self.state / ".data/monitor-runs" / run_id / "deepseek-crawl.json"
            raw.parent.mkdir(parents=True)
            raw.write_text("{}")
        self.api.return_value = {"runs": [
            {"id": current, "platform": "deepseek", "status": "done", "createdAt": start, "finishedAt": start},
            {"id": older, "platform": "deepseek", "status": "done", "createdAt": start - 604800000,
             "finishedAt": start - 604800000},
            {"id": failed, "platform": "deepseek", "status": "failed", "createdAt": start, "finishedAt": start},
        ]}
        report = {"start": "2026-11-23", "end": "2026-11-29", "source": "runs", "title": "GEO 监测周报"}
        with patch.object(cycle, "ROOT", self.state):
            self.assertEqual(cycle.answer_paths(report), [
                self.state / ".data/monitor-runs" / current / "deepseek-crawl.json"])

    def test_exact_round_keeps_monday_samples_separate_from_partial_calendar_week(self):
        monday = date(2026, 12, 7)
        saturday = self.time(9, day=12)
        rollover = self.time(2, day=14)
        due = int(saturday.timestamp() * 1000)
        finished = int(rollover.timestamp() * 1000)
        report = self.week_report(monday)
        report["round"] = {"scheduleId": cycle.MONITOR_SCHEDULE, "occurrence": due, "sampledThrough": "2026-12-14"}
        calendar = {**report, "totalSamples": 75}
        samples = [{"question": row["question"], "ok": True,
                    "result": {"collected_at": rollover.isoformat()}} for row in report["questions"]]
        runs = []
        for index, platform in enumerate(cycle.MONITOR_PLATFORMS):
            run_id = f"03701794-3013-4a17-bdbd-7be048fc16d{index}"
            raw = self.state / ".data/monitor-runs" / run_id / f"{platform}-crawl.json"
            raw.parent.mkdir(parents=True)
            cycle.write_json(raw, {"samples": samples})
            runs.append({"id": run_id, "platform": platform, "status": "done", "total": 20,
                         "scheduleId": cycle.MONITOR_SCHEDULE, "occurrence": due,
                         "createdAt": finished, "finishedAt": finished})
        self.api.side_effect = [{"runs": runs}, report, calendar]
        with patch.object(cycle, "ROOT", self.state):
            selected, sources, waiting = cycle.scheduled_week(monday)
        self.assertEqual(selected["totalSamples"], 100)
        self.assertEqual(selected["round"]["sampledThrough"], "2026-12-14")
        self.assertEqual(selected["calendarWeek"]["totalSamples"], 75)
        self.assertEqual(len(sources), 5)
        self.assertEqual(waiting, "")
        self.assertIn(f"round?week={monday}&occurrence={due}&schedule=", self.api.call_args_list[1].args[0])

    def test_receipts_are_joined_to_channel_using_batch_ids(self):
        self.api.return_value = {"batches": [{"id": "a", "platform": "toutiao"},
                                             {"id": "b", "platform": "other"}],
                                 "receipts": [{"batch": "a", "state": "confirmed"},
                                              {"batch": "b", "state": "confirmed"}]}
        actual = cycle.queue_summary()
        self.assertEqual(actual["receipts"], [{"batch": "a", "platform": "toutiao", "state": "confirmed"}])

    def test_daily_count_uses_beijing_acceptance_day_including_scheduled_once(self):
        queue = {"receipts": [
            {"state": "scheduled", "platform": "toutiao", "platformAt": "2026-12-02T09:30",
             "confirmedAt": "2026-11-30T16:00:00Z"},
            {"state": "submitted", "platform": "toutiao", "platformAt": "2026-12-02T08:00"},
            {"state": "scheduled", "platform": "baijiahao", "platformAt": "2026-12-01T16:00",
             "confirmedAt": "2026-11-30T15:00:00Z"},
        ]}
        accepted = cycle.daily_receipts(date(2026, 12, 1), self.state, queue)
        counts = json.loads((self.state / "daily-receipts.json").read_text())["channels"]
        self.assertEqual(len(accepted), 1)
        self.assertEqual(counts["toutiao"], {"accepted": 1, "target": 15, "remaining": 14})
        self.assertEqual(counts["baijiahao"]["accepted"], 0)

    def test_receipt_days_align_with_workbench_at_midnight(self):
        direct = {"state": "submitted", "platformAt": "2026-11-30T23:59",
                  "confirmedAt": "2026-11-30T16:01:00Z"}
        scheduled = {"state": "scheduled", "platformAt": "2026-12-01T11:10"}
        self.assertEqual(cycle.accepted_day(direct), date(2026, 11, 30))
        self.assertIsNone(cycle.accepted_day(scheduled))

    def test_november_daily_target_counts_other_platforms_by_registered_quantity(self):
        self.api.return_value = {"jobs": [
            {"platformId": "sohu", "kind": "manual", "quantity": 3,
             "publication": {"recordedDay": "2026-11-26", "state": "published"}},
            {"platformId": "baijiahao", "publication": {"recordedDay": "2026-11-26", "state": "published"}},
            {"platformId": "wechat", "kind": "manual", "quantity": 9,
             "publication": {"recordedDay": "2026-11-27", "state": "published"}},
        ]}
        cycle.daily_receipts(date(2026, 11, 26), self.state, {"receipts": []})
        actual = json.loads((self.state / "daily-receipts.json").read_text())
        self.assertEqual(actual["allChannels"], {"target": 19, "recorded": 4,
                         "byPlatform": {"sohu": 3, "baijiahao": 1}})

    def test_next_morning_reconciles_a_late_confirmed_receipt(self):
        previous = self.state / "days/2026-12-01"
        previous.mkdir(parents=True)
        cycle.write_json(previous / "latest-release.json", {"channels": {"toutiao": {"batch": "late"}}})
        cycle.daily_receipts(date(2026, 12, 1), previous, {"receipts": [],
                             "batches": [{"id": "late", "state": "waiting"}]})
        with patch.object(cycle, "queue_summary", return_value={"batches": [{"id": "late", "state": "completed"}],
             "receipts": [{"state": "scheduled", "platform": "toutiao", "confirmedAt": "2026-12-01T09:19:00Z"}]}):
            self.assertIn("2026-12-01", cycle.reconcile_previous_day(date(2026, 12, 2)))
        actual = json.loads((previous / "daily-receipts.json").read_text())
        self.assertFalse(actual["pending"])
        self.assertEqual(actual["channels"]["toutiao"]["accepted"], 1)

    def test_transition_weekdays_keep_the_existing_three_separate_stages(self):
        def saved(file):
            def stage(_, folder):
                (folder / file).touch()
                return file
            return stage

        folder = self.state / "days/2026-11-27"
        folder.mkdir(parents=True)
        cycle.write_json(folder / "hour-11.json", {"stage": "发布", "state": "handled"})

        with patch.object(cycle, "choose_topics", side_effect=saved("plan.json")) as plan, \
             patch.object(cycle, "create_word", side_effect=saved("drafts.json")) as create, \
             patch.object(cycle, "review_word", side_effect=saved("releases.json")) as review, \
             patch.object(cycle, "dispatch_release", return_value="已交给发布员") as dispatch:
            for day in (date(2026, 11, 26), date(2026, 11, 27)):
                self.assertIsNone(cycle.schedule_slot(day, 9))
                self.assertEqual([cycle.schedule_slot(day, hour)["phase"] for hour in (10, 11, 12, 16)],
                                 ["plan", "create", "review_publish", "close"])
            self.assertIn("plan.json", cycle.perform(self.time(10, 27, 11)))
            self.assertIn("本小时已办理", cycle.perform(self.time(10, 27, 11)))
            self.assertIn("drafts.json", cycle.perform(self.time(11, 27, 11)))
            self.assertIn("已交给发布员", cycle.perform(self.time(12, 27, 11)))
            for call in (plan, create, review, dispatch):
                call.assert_called_once()

    def test_morning_creates_self_checks_and_hands_off_without_an_extra_model_call(self):
        morning = self.time(9, 30, 11)
        day = morning.date().isoformat()
        folder = self.state / "days" / day
        folder.mkdir(parents=True)
        articles = self.state / "articles"
        files = articles / day / "GEO文章"
        ready = "同一批女装试单.docx"
        unapproved = "未经自检的稿件.docx"
        plan = {"day": day, "baijiahao": [
            {"file": name, "question": "如何验仓", "evidence": ["公司仓库资料"]}
            for name in (ready, unapproved)], "toutiao": []}
        cycle.write_json(folder / "plan.json", plan)
        photo_sources = {"directory": str(self.state / "实拍"), "defaultDirectories": []}
        self.api.side_effect = lambda path: photo_sources if path == "/api/geo/photo-settings" else {"runs": [], "schedules": []}

        def create(*_, **__):
            self.assertEqual(json.loads((folder / "photo-sources.json").read_text()), photo_sources)
            for filename in (ready, unapproved):
                with ZipFile(files / filename, "w") as document:
                    document.writestr("word/document.xml", "<text/>")
                    document.writestr("word/media/photo.png", "image")
            return {"day": day, "baijiahao": [{"file": ready, "sha256": cycle.docx_hash(files / ready)}],
                    "toutiao": []}

        def dispatch(_, day_dir):
            progress = json.loads((day_dir / "hour-09.json").read_text())
            self.assertEqual(progress["state"], "running")
            self.assertIn("updatedAt", progress)
            self.assertEqual(json.loads((day_dir / "releases.json").read_text())["baijiahao"][0]["file"], ready)
            self.assertEqual(len(json.loads((day_dir / "releases.json").read_text())["baijiahao"]), 1)
            return "首批已委托"

        with patch.object(cycle, "ARTICLES", articles), patch.object(cycle, "model_json", side_effect=create) as model, \
             patch.object(cycle, "dispatch_release", side_effect=dispatch) as publisher, \
             patch.object(cycle, "prior_weekday_work") as late:
            self.assertIn("首批已委托", cycle.perform(morning))
            self.assertIn("本小时已办理", cycle.perform(morning))
        model.assert_called_once()
        publisher.assert_called_once()
        late.assert_not_called()
        for hour in (10, 11, 12):
            self.assertIsNone(cycle.schedule_slot(morning.date(), hour))
        self.assertEqual(json.loads((folder / "hour-09.json").read_text())["state"], "handled")

    def test_morning_waits_for_weekend_plan_and_afternoon_resumes(self):
        with patch.object(cycle, "choose_topics", return_value="等待周末发稿清单"), \
             patch.object(cycle, "create_word") as create, patch.object(cycle, "review_word") as review, \
             patch.object(cycle, "dispatch_release") as dispatch:
            self.assertIn("等待周末", cycle.perform(self.time(9)))
            create.assert_not_called()
            review.assert_not_called()
            dispatch.assert_not_called()
        marker = self.state / "days/2026-12-01/hour-09.json"
        self.assertEqual(json.loads(marker.read_text())["state"], "waiting")

        def complete(file):
            def stage(_, day_dir):
                (day_dir / file).touch()
                return file
            return stage

        with patch.object(cycle, "choose_topics", side_effect=complete("plan.json")), \
             patch.object(cycle, "create_word", side_effect=complete("drafts.json")) as create, \
             patch.object(cycle, "review_word", side_effect=complete("review.md")) as review, \
             patch.object(cycle, "retrospective", return_value="回执已核对"):
            self.assertIn("回执已核对", cycle.perform(self.time(16)))
            create.assert_called_once()
            review.assert_called_once()

    def test_weekend_runs_only_research_and_does_not_dispatch_even_if_manifest_exists(self):
        folder = self.state / "days/2026-12-05"
        folder.mkdir(parents=True)
        (folder / "releases.json").touch()
        with patch.object(cycle, "research", return_value=("waiting", "等待监测完成")) as study, \
             patch.object(cycle, "dispatch_release") as dispatch, patch.object(cycle, "create_word") as create:
            self.assertIn("未安排 Codex", cycle.perform(self.time(9, day=5)))
            self.assertIn("等待监测", cycle.perform(self.time(13, day=5)))
            self.assertIn("等待监测", cycle.perform(self.time(10, day=6)))
            self.assertEqual(study.call_count, 2)
            self.assertFalse(study.call_args_list[0].kwargs["finalize"])
            self.assertTrue(study.call_args_list[1].kwargs["finalize"])
            dispatch.assert_not_called()
            create.assert_not_called()
        marker = json.loads((folder / "hour-13.json").read_text())
        self.assertEqual(marker.get("state"), "waiting")
        self.assertEqual(cycle.publishing_limit(date(2026, 12, 5)), 0)
        self.assertEqual(cycle.publishing_limit(date(2026, 12, 6)), 0)

    def test_first_december_workday_applies_saved_november_question_decision(self):
        folder = self.state / "weeks/2026-11-23"
        folder.mkdir(parents=True)
        receipt = {"coverage": "complete", "strategyReady": True, "questionReview": True, "signature": "round"}
        cycle.write_json(folder / "source.json", receipt)
        with patch.object(cycle, "revise_questions", return_value=" · 已更新下次监测题") as revise, \
             patch.object(cycle, "research") as study, patch.object(cycle, "choose_topics", return_value="选题"), \
             patch.object(cycle, "retrospective", return_value="回执已核算"):
            self.assertIn("选题", cycle.perform(self.time(9, day=30, month=11)))
            revise.assert_not_called()
            cycle.perform(self.time(16))
            revise.assert_called_once()
            study.assert_not_called()

    def test_monday_can_finish_a_late_weekend_round_and_keep_friday_receipts(self):
        friday = self.state / "days/2026-11-27"
        friday.mkdir(parents=True)
        cycle.write_json(friday / "daily-receipts.json", {"pending": True})
        monday = date(2026, 11, 30)
        previous_monday = date(2026, 11, 23)
        round_data = (self.week_report(previous_monday), [], "")
        with patch.object(cycle, "scheduled_week", return_value=round_data) as read, \
             patch.object(cycle, "research", return_value=("handled", "已完成周末策略")) as study, \
             patch.object(cycle, "queue_summary", return_value={"batches": [], "receipts": []}), \
             patch.object(cycle, "choose_topics", return_value="尚无日期清单") as plan:
            self.assertIn("2026-11-27 的回执", cycle.perform(self.time(9, day=30, month=11)))
            read.assert_called_once_with(previous_monday)
            study.assert_called_once_with(monday, self.state / "days/2026-11-30",
                                          finalize=True, monday=previous_monday, observed=round_data)
            self.assertEqual(plan.call_count, 2)
        self.assertFalse(json.loads((friday / "daily-receipts.json").read_text())["pending"])

    def test_release_runs_once_on_its_scheduled_day(self):
        for date_text in ("2026-11-25", "2026-12-01"):
            p = self.state / "days" / date_text
            p.mkdir(parents=True)
            (p / "releases.json").touch()
        result = subprocess.CompletedProcess([], 0, stdout='{"state":"queued"}')
        with patch.object(cycle.subprocess, "run", return_value=result) as worker:
            self.assertIn("准备阶段", cycle.perform(self.time(12, day=25, month=11)))
            worker.assert_not_called()
            self.assertIn("queued", cycle.perform(self.time(9)))
            self.assertIn("已办理", cycle.perform(self.time(9)))
            worker.assert_called_once()
            self.assertEqual(worker.call_args.args[0][-2:], ["--day", "2026-12-01"])

    def test_last_november_days_publish_three_per_connected_channel(self):
        before = date(2026, 11, 25)
        end_of_month = date(2026, 11, 26)
        self.assertEqual(cycle.publishing_limit(before), 0)
        self.assertEqual(cycle.publishing_limit(end_of_month), 3)
        self.assertEqual(cycle.publishing_limit(date(2026, 12, 1)), 15)
        entries = {"day": end_of_month.isoformat(), **{p: [{}, {}, {}] for p in cycle.PLATFORMS}}
        self.assertEqual(len(cycle.channel_entries(entries, end_of_month)), 2)
        entries["baijiahao"].append({})
        with self.assertRaisesRegex(cycle.CycleError, "超过篇数"):
            cycle.channel_entries(entries, end_of_month)
        cycle.daily_receipts(end_of_month, self.state, {"receipts": []})
        prepared = json.loads((self.state / "daily-receipts.json").read_text())
        self.assertEqual([v["target"] for v in prepared["channels"].values()], [3, 3])

    def test_late_review_dispatches_in_same_slot_and_checks_again_at_close(self):
        folder = self.state / "days/2026-12-01"
        folder.mkdir(parents=True)
        for artifact in ("week.json", "plan.json", "drafts.json"):
            (folder / artifact).touch()

        def review(_, day_dir):
            (day_dir / "releases.json").touch()
            (day_dir / "review.md").touch()
            return "通过"

        with patch.object(cycle, "review_word", side_effect=review), \
             patch.object(cycle, "dispatch_release", side_effect=["首批已委托", "补发已委托"]) as dispatch, \
             patch.object(cycle, "retrospective", return_value="完成对账") as close:
            self.assertIn("首批已委托", cycle.perform(self.time(9)))
            self.assertEqual(cycle.perform(self.time(16)), "补发已委托 · 完成对账")
            self.assertEqual(dispatch.call_count, 2)
            close.assert_called_once()

    def test_final_release_still_runs_when_model_quota_is_unavailable(self):
        folder = self.state / "days/2026-12-01"
        folder.mkdir(parents=True)
        for artifact in ("releases.json", "model-unavailable.json"):
            (folder / artifact).touch()
        with patch.object(cycle, "dispatch_release", return_value="已接续") as dispatch, \
             patch.object(cycle, "queue_summary", return_value={"receipts": []}):
            self.assertIn("已接续", cycle.perform(self.time(16)))
            self.assertTrue((folder / "daily-receipts.json").is_file())
            self.assertIn("已办理", cycle.perform(self.time(16)))
            dispatch.assert_called_once()

    def test_question_revision_starts_in_december_and_applies_once_per_evidence(self):
        folder = self.state / "weeks/2026-11-23"
        folder.mkdir(parents=True)
        proposal = {"signature": "week-evidence", "replacements": [{"from": "问题甲", "to": "问题乙"}],
                    "reason": "补证"}
        cycle.write_json(folder / "monitor-questions.json", proposal)
        result = subprocess.CompletedProcess([], 0, stdout='{"changed":true}')
        with patch.object(cycle.subprocess, "run", return_value=result) as update:
            november = date(2026, 11, 30)
            self.assertEqual(cycle.revise_questions(november, self.state, folder, "week-evidence"), "")
            update.assert_not_called()
            december = date(2026, 12, 1)
            self.assertIn("已更新", cycle.revise_questions(december, self.state, folder, "week-evidence"))
            manifest = json.loads((self.state / "monitor-questions.json").read_text())
            self.assertEqual(manifest["day"], "2026-12-01")
            self.assertEqual(manifest["replacements"], proposal["replacements"])
            self.assertEqual(cycle.revise_questions(december, self.state, folder, "week-evidence"), "")
            self.assertIn("保留", cycle.revise_questions(december, self.state, folder, "new-evidence"))
            update.assert_called_once()

    def test_invalid_strategy_preserves_completed_analysis_and_retries_only_decision(self):
        monday = date(2026, 12, 7)
        sunday = date(2026, 12, 13)
        report = self.week_report(monday)
        full = self.research_decision(report)
        incomplete = {key: value for key, value in full.items() if key != "strategy"}
        with patch.object(cycle, "scheduled_week", return_value=(report, [], "")), \
             patch.object(cycle, "research_signature", return_value="round"), \
             patch.object(cycle, "model_json", side_effect=[incomplete, full]) as model, \
             patch.object(cycle, "revise_questions", return_value=""):
            with self.assertRaisesRegex(cycle.CycleError, "有效的下周策略"):
                cycle.research(sunday, self.state, finalize=True)
            self.assertTrue((self.state / "weeks/2026-12-07/analysis.md").is_file())
            self.assertEqual(cycle.research(sunday, self.state, finalize=True)[0], "handled")
            self.assertIn("已有逐项分析", model.call_args.args[0])
            self.assertEqual(cycle.research(sunday, self.state, finalize=True)[0], "handled")
            self.assertEqual(model.call_count, 2)

    def test_skill_prompt_uses_relevant_local_methods_and_installed_fallback(self):
        library = self.state / "library"
        installed = self.state / "installed"
        intent = library / "yao-geo-intent-miner/SKILL.md"
        roadmap = installed / "yao-geo-execution-roadmap/SKILL.md"
        other = installed / "yao-geo-tracking/SKILL.md"
        for path in (intent, roadmap, other):
            path.parent.mkdir(parents=True)
            path.write_text("测试 Skill 入口")
        reference = intent.parent / "references/intent-mining-method.md"
        reference.parent.mkdir()
        reference.write_text("原有问法")

        with patch.object(cycle, "GEO_SKILL_LIBRARY", library), patch.object(cycle, "INSTALLED_SKILLS", installed):
            prompt = cycle.common_prompt(date(2026, 12, 1), "制定当天选题")
            before = cycle.research_method_signature()
            reference.write_text("新版问法")
            self.assertNotEqual(cycle.research_method_signature(), before)
        self.assertIn(str(intent), prompt)
        self.assertIn(str(reference), prompt)
        self.assertIn(str(roadmap), prompt)
        self.assertNotIn(str(other), prompt)

    def test_next_week_strategy_requires_complete_report_sections_and_question_coverage(self):
        report = self.week_report(date(2026, 12, 7))
        decision = self.research_decision(report)
        for field in ("sections", "platforms", "questions"):
            with self.assertRaisesRegex(cycle.CycleError, "缺少"):
                cycle.render_analysis({**decision, field: []}, report)
        questions = decision["questions"][:-1]
        with self.assertRaisesRegex(cycle.CycleError, "逐题"):
            cycle.render_analysis({**decision, "questions": questions}, report)
        december = cycle.strategy_for(decision, date(2026, 12, 7), report)
        self.assertEqual(december["to"], "2026-12-20")

    def test_rejected_question_proposal_is_rewritten_from_the_receipt(self):
        monday = date(2026, 12, 7)
        sunday = date(2026, 12, 13)
        report = self.week_report(monday)
        revised = self.research_decision(report)
        original = {**revised, "replacements": [{"from": "原题", "to": "新题"}], "reason": "补证"}
        rejected = subprocess.CompletedProcess([], 2, stdout="", stderr="对照题须逐字保留")
        accepted = subprocess.CompletedProcess([], 0, stdout='{"changed":false}')
        with patch.object(cycle, "scheduled_week", return_value=(report, [], "")), \
             patch.object(cycle, "research_signature", return_value="round"), \
             patch.object(cycle, "model_json", side_effect=[original, revised]) as decide, \
             patch.object(cycle.subprocess, "run", side_effect=[rejected, accepted]):
            self.assertIn("重新拟题", cycle.research(sunday, self.state, finalize=True)[1])
            self.assertIn("已保留", cycle.research(sunday, self.state, finalize=True)[1])
            self.assertIn("对照题须逐字保留", decide.call_args.args[0])
        saved = self.state / "weeks/2026-12-07/monitor-questions.json"
        self.assertEqual(json.loads(saved.read_text())["replacements"], [])

    def test_review_rejects_unplanned_unproduced_or_changed_files_and_supports_cross_channel(self):
        day = date(2026, 12, 1)
        word = self.state / "原生稿.docx"
        with ZipFile(word, "w") as f:
            f.writestr("word/document.xml", "<test/>")
            f.writestr("word/media/photo.png", "test only")
        file = {"file": word.name, "sha256": cycle.docx_hash(word)}
        entry = {"file": word.name, "question": "如何验收", "evidence": ["文件 第 2 节"]}
        plan = {"day": day.isoformat(), "toutiao": [entry], "baijiahao": [entry]}
        drafts = {"day": day.isoformat(), "toutiao": [file], "baijiahao": [file]}
        cycle.validate_plan(plan, day)
        self.assertEqual(cycle.manifest_files(drafts, day, self.state, plan, drafts), drafts)
        for changed_plan, changed_drafts in (({**plan, "toutiao": []}, drafts),
                                             (plan, {**drafts, "toutiao": []})):
            with self.assertRaises(cycle.CycleError):
                cycle.manifest_files(drafts, day, self.state, changed_plan, changed_drafts)
        with ZipFile(word, "a") as f:
            f.writestr("word/alternate.xml", "<changed/>")
        with self.assertRaisesRegex(cycle.CycleError, "指纹"):
            cycle.manifest_files(drafts, day, self.state, plan, drafts)
        word.write_bytes(word.read_bytes().replace(b"<test/>", b"<wrong>"))
        self.assertIsNone(cycle.docx_hash(word))

    def test_chatgpt_quota_stops_repeated_model_requests_for_that_day(self):
        quota = subprocess.CompletedProcess([], 1, stdout="", stderr="429 quota exhausted")
        def plan(_, folder):
            cycle.run_codex("生成选题", folder / "test.md")
        with patch.object(cycle.subprocess, "run", return_value=quota) as request, \
             patch.object(cycle, "choose_topics", side_effect=plan):
            with self.assertRaisesRegex(cycle.CycleError, "限流"):
                cycle.perform(self.time(10, 27, 11))
            self.assertIn("暂不可用", cycle.perform(self.time(11, 27, 11)))
            request.assert_called_once()
            status = json.loads((self.state / "days/2026-11-27/model-unavailable.json").read_text())
            self.assertEqual(status["stage"], "确定当日选题")


if __name__ == "__main__":
    unittest.main()
