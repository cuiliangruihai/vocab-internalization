"""Measure real API routes on an isolated, fictional library of realistic size."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import statistics
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

from fastapi.testclient import TestClient

from scripts.ui_qa import isolated_runtime

BASE_LIBRARY_ITEMS = 3204
TRANSLATION_NOISE_ITEMS = 12000
ANSWER_SAMPLES = 20
CAPACITY_DAYS = 5
CAPACITY_PER_DAY = 200


def seed_library(item_count: int = 3204, entry_count: int = 50000) -> None:
    from api import deps
    from api.services.study_calendar import study_day, study_day_start

    today = study_day_start(study_day())
    due = (today - timedelta(days=1)).isoformat()
    started = (today - timedelta(days=14)).isoformat()
    history = (today - timedelta(days=10)).isoformat()
    with deps.connect() as conn:
        conn.execute("INSERT INTO learning_sets(id,owner_scope,name,source_kind,source_id) VALUES('perf-set','anonymous','性能样例','personal','perf-set')")
        conn.executemany(
            """INSERT INTO learning_items(id,text,normalized_text,item_type,meaning_zh,primary_skill,practice_skills,started_at,status)
               VALUES(?,?,?,'word','虚构的性能样例','reading','["reading"]',?,?)""",
            [(f'perf-{i}', f'fictional{i}', f'fictional{i}', started if i < 1000 else None,
              'learning' if i < 1000 else 'new') for i in range(item_count)],
        )
        conn.executemany(
            """INSERT INTO item_skill_states(id,item_id,skill,score,review_count,next_review_at)
               VALUES(?,?,?,?,?,?)""",
            [(f'perf-state-{i}-{skill}', f'perf-{i}', skill, 20 if i < 1000 else 0,
              1 if i < 1000 and skill == 'reading' else 0, due)
             for i in range(item_count) for skill in ('reading','listening','spelling','speaking','usage')],
        )
        conn.executemany(
            """INSERT INTO learning_set_entries(id,learning_set_id,text,normalized_text,meaning_zh,position)
               VALUES(?,'perf-set',?,?,'虚构的性能样例',?)""",
            [(f'perf-entry-{i}', f'fictional{i}', f'fictional{i}', i) for i in range(entry_count)],
        )
        conn.execute("INSERT INTO user_learning_settings(user_scope,selected_learning_set_ids) VALUES('anonymous', ?)",
                     (json.dumps(['perf-set']),))
        conn.executemany(
            """INSERT INTO practice_tasks(id,item_id,skill,task_type,prompt,status,created_at)
               VALUES(?,?,'reading','choice','虚构样例','completed',?)""",
            [(f'perf-task-{i}', f'perf-{i % item_count}', history) for i in range(8000)],
        )
        conn.executemany(
            """INSERT INTO practice_results(id,task_id,item_id,skill,task_type,is_correct,created_at)
               VALUES(?,?,?,'reading','choice',1,?)""",
            [(f'perf-result-{i}', f'perf-task-{i}', f'perf-{i % item_count}', history) for i in range(7000)],
        )


def seed_translation_workload(item_count: int = 12000, answer_count: int = 12) -> None:
    """Add isolated local terms for translation and answer-submission scenarios."""
    from api import deps

    now = datetime.now(timezone.utc).isoformat()
    with deps.connect() as conn:
        conn.executemany(
            """INSERT INTO learning_items
               (id,text,normalized_text,item_type,meaning_zh,priority,primary_skill,practice_skills,status)
               VALUES(?,?,?,'word','虚构的切词样例','skip','reading','[\"reading\"]','new')""",
            [(f'perf-translation-{i}', f'translationnoise{i:05d}', f'translationnoise{i:05d}')
             for i in range(item_count)],
        )
        conn.execute(
            """INSERT INTO learning_items
               (id,text,normalized_text,item_type,meaning_zh,priority,primary_skill,practice_skills,status)
               VALUES('perf-translation-anchor','perfanchor','perfanchor','word','锚点词','recognize','reading','[\"reading\"]','new')"""
        )
        conn.execute(
            """INSERT INTO item_skill_states(id,item_id,skill,score,review_count,next_review_at)
               VALUES('perf-translation-anchor-reading','perf-translation-anchor','reading',0,0,?)""",
            (now,),
        )
        answer_rows = []
        for index in range(answer_count):
            item_id = f'perf-answer-item-{index}'
            answer_rows.append((item_id, f'perfanswer{index:03d}', f'perfanswer{index:03d}'))
        conn.executemany(
            """INSERT INTO learning_items
               (id,text,normalized_text,item_type,meaning_zh,priority,primary_skill,practice_skills,status)
               VALUES(?,?,?,'word','提交性能样例','recognize','reading','[\"reading\"]','new')""",
            answer_rows,
        )
        conn.executemany(
            """INSERT INTO item_skill_states(id,item_id,skill,score,review_count,next_review_at)
               VALUES(?,?,'reading',0,0,?)""",
            [(f'{item_id}-reading', item_id, now) for item_id, _, _ in answer_rows],
        )
        conn.executemany(
            """INSERT INTO practice_tasks
               (id,item_id,skill,task_type,prompt,correct_answer,options,status,created_at)
               VALUES(?,?,'reading','reading_choice','提交性能样例','提交性能样例',?, 'pending',?)""",
            [(f'perf-answer-task-{index}', item_id, json.dumps(['提交性能样例', '其他答案'], ensure_ascii=False), now)
             for index, (item_id, _, _) in enumerate(answer_rows)],
        )


def seed_full_capacity_days(full_days: int = 5, daily_limit: int = 200) -> date:
    """Fill consecutive Shanghai study days with reviewed fictional items."""
    from api import deps
    from api.services.study_calendar import next_study_day_at, study_day, study_day_start

    first_due_day = study_day(datetime.fromisoformat(next_study_day_at(1, datetime.now(timezone.utc))))
    queue_items = []
    queue_states = []
    for day_offset in range(full_days):
        due_at = study_day_start(first_due_day + timedelta(days=day_offset)).isoformat()
        for position in range(daily_limit):
            item_id = f'perf-capacity-{day_offset}-{position}'
            text = f'capacityitem{day_offset:02d}{position:04d}'
            queue_items.append((item_id, text, text, due_at))
            queue_states.append((f'{item_id}-reading', item_id, due_at))

    with deps.connect() as conn:
        conn.execute(
            """INSERT INTO user_learning_settings(user_scope,daily_review_limit,selected_learning_set_ids)
               VALUES('anonymous',?,'[]')
               ON CONFLICT(user_scope) DO UPDATE SET daily_review_limit=excluded.daily_review_limit""",
            (daily_limit,),
        )
        conn.executemany(
            """INSERT INTO learning_items
               (id,text,normalized_text,item_type,meaning_zh,priority,primary_skill,practice_skills,status,started_at)
               VALUES(?,?,?,'word','容量样例','recognize','reading','[\"reading\"]','learning',?)""",
            [(item_id, text, normalized, due_at)
             for item_id, text, normalized, due_at in queue_items],
        )
        conn.executemany(
            """INSERT INTO item_skill_states(id,item_id,skill,score,review_count,next_review_at)
               VALUES(?,?,'reading',20,1,?)""",
            queue_states,
        )
    return first_due_day


class _TranslationCpuGate:
    """Synchronize against SQLite VM CPU execution, independent of translator internals."""

    def __init__(self, minimum_overlap_ms: float = 12.0) -> None:
        self.translation_cpu_started = threading.Event()
        self.submit_request_entered = threading.Event()
        self.minimum_overlap_ms = minimum_overlap_ms
        self.cpu_overlap_ms = 0.0
        self.vm_callbacks = 0
        self._state = 1

    def mark_submit_request_entered(self) -> None:
        self.submit_request_entered.set()

    def sqlite_progress(self) -> int:
        self.vm_callbacks += 1
        if self.vm_callbacks < 20 or self.translation_cpu_started.is_set():
            return 0

        active_started = time.perf_counter()
        self.translation_cpu_started.set()
        deadline = active_started + 10
        overlap_cpu_started: float | None = None
        while True:
            # Keep the translation's SQLite VM callback doing CPU work while
            # the ASGI wrapper observes the answer request entering the app.
            for _ in range(128):
                self._state = (self._state * 48271) % 2147483647
            now = time.perf_counter()
            if self.submit_request_entered.is_set():
                if overlap_cpu_started is None:
                    overlap_cpu_started = time.thread_time()
                if (time.thread_time() - overlap_cpu_started) * 1000 >= self.minimum_overlap_ms:
                    break
            if now >= deadline:
                return 1
        cpu_ended = time.thread_time()
        assert overlap_cpu_started is not None
        self.cpu_overlap_ms = max(0.0, (cpu_ended - overlap_cpu_started) * 1000)
        return 0


class _ASGIRequestEntryProbe:
    """Signal from the ASGI boundary when the expected answer POST enters the app."""

    def __init__(self, app) -> None:
        self.app = app
        self._lock = threading.Lock()
        self._expected_path: str | None = None
        self._gate: _TranslationCpuGate | None = None

    def arm(self, path: str, gate: _TranslationCpuGate) -> None:
        with self._lock:
            if self._gate is not None:
                raise RuntimeError('an ASGI request-entry probe is already armed')
            self._expected_path = path
            self._gate = gate

    def disarm(self, gate: _TranslationCpuGate) -> None:
        with self._lock:
            if self._gate is gate:
                self._expected_path = None
                self._gate = None

    async def __call__(self, scope, receive, send) -> None:
        gate = None
        if (scope.get('type') == 'http' and scope.get('method') == 'POST'):
            with self._lock:
                if scope.get('path') == self._expected_path:
                    gate = self._gate
                    self._expected_path = None
                    self._gate = None
        if gate is not None:
            gate.mark_submit_request_entered()
        await self.app(scope, receive, send)


def measure_concurrent_submissions(
    client: TestClient,
    request_entry_probe: _ASGIRequestEntryProbe,
    sample_count: int = 12,
) -> dict:
    """Measure answer POSTs while a real local translation request scans the library."""
    from api.services import browser_reading as browser_reading_service

    submit_ms: list[float] = []
    card_data_ready_ms: list[float] = []
    overlap_cpu_ms: list[float] = []
    original_translate = browser_reading_service.translate_sentence

    for index in range(sample_count):
        gate = _TranslationCpuGate()

        def observed_translate(conn, *args, **kwargs):
            # SQLite calls this handler after VM instructions have executed; it
            # does not depend on candidate counts, regex calls, or translation code.
            conn.set_progress_handler(gate.sqlite_progress, 1000)
            try:
                return original_translate(conn, *args, **kwargs)
            finally:
                conn.set_progress_handler(None, 0)

        browser_reading_service.translate_sentence = observed_translate
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                translation = pool.submit(
                    client.post,
                    '/api/browser-reading/translate',
                    json={'text': 'perfanchor', 'source_language': 'en', 'links': []},
                )
                if not gate.translation_cpu_started.wait(timeout=10):
                    translation.result(timeout=30)
                    raise RuntimeError('translation did not reach the SQLite CPU synchronization point')

                submit_path = f'/api/practice/perf-answer-task-{index}/submit'
                request_entry_probe.arm(submit_path, gate)

                def submit_and_load_card():
                    started = time.perf_counter()
                    response = client.post(
                        submit_path,
                        json={'user_answer': '提交性能样例'},
                    )
                    response.raise_for_status()
                    result = response.json()
                    submit_elapsed = (time.perf_counter() - started) * 1000
                    if not result.get('is_correct') or not result.get('unit_complete'):
                        raise AssertionError(f'performance answer did not complete: {result}')

                    card_response = client.get(f'/api/items/perf-answer-item-{index}')
                    card_response.raise_for_status()
                    card = card_response.json()
                    if card.get('text') != f'perfanswer{index:03d}':
                        raise AssertionError(f'word-card payload was unavailable: {card.get("id")}')
                    ready_elapsed = (time.perf_counter() - started) * 1000
                    return submit_elapsed, ready_elapsed

                submit_result = pool.submit(submit_and_load_card)
                answer_times = submit_result.result(timeout=30)
                translation_response = translation.result(timeout=30)
                translation_response.raise_for_status()
                translated = translation_response.json()
                if not any(segment.get('term') == 'perfanchor' for segment in translated.get('segments', [])):
                    raise AssertionError('the overlapping translation did not return the local anchor term')
                if not gate.submit_request_entered.is_set():
                    raise AssertionError('the ASGI app did not observe the answer request entering')
                if gate.cpu_overlap_ms < gate.minimum_overlap_ms:
                    raise AssertionError(f'translation CPU overlap was only {gate.cpu_overlap_ms:.2f} ms')
                submit_ms.append(answer_times[0])
                card_data_ready_ms.append(answer_times[1])
                overlap_cpu_ms.append(gate.cpu_overlap_ms)
        finally:
            request_entry_probe.disarm(gate)
            browser_reading_service.translate_sentence = original_translate

    return {
        'samples': sample_count,
        'translation': {
            'route': '/api/browser-reading/translate',
            'local_library_items_scanned': BASE_LIBRARY_ITEMS + TRANSLATION_NOISE_ITEMS + 1 + ANSWER_SAMPLES,
            'synchronization': 'SQLite VM progress handler after at least 20,000 VM instructions; ASGI wrapper observes the exact answer POST path enter the app before measuring the remaining translation thread CPU',
            'minimum_cpu_overlap_ms': _TranslationCpuGate().minimum_overlap_ms,
            'cpu_overlap_p95_ms': percentile_ms(overlap_cpu_ms),
            'cpu_overlap_min_ms': round(min(overlap_cpu_ms), 2),
        },
        'submit_response_p50_ms': round(statistics.median(submit_ms), 2),
        'submit_response_p95_ms': percentile_ms(submit_ms),
        'word_card_data_ready_p50_ms': round(statistics.median(card_data_ready_ms), 2),
        'word_card_data_ready_p95_ms': percentile_ms(card_data_ready_ms),
        'word_card_data_ready_definition': 'submit response plus GET /api/items/{id}; DOM visibility is measured by the Playwright performance scenario',
    }


def measure_full_capacity_schedule(
    sample_count: int = 5,
    full_days: int = 5,
    daily_limit: int = 200,
    first_due_day: date | None = None,
) -> dict:
    from api import deps
    from api.services.learning_progress import next_review_at_with_capacity
    from api.services.study_calendar import next_study_day_at, study_day

    operation_time = datetime.now(timezone.utc)
    due_day = first_due_day or study_day(datetime.fromisoformat(next_study_day_at(1, operation_time)))
    samples = []
    for _ in range(sample_count):
        started = time.perf_counter()
        with deps.connect() as conn:
            due_at = next_review_at_with_capacity(
                conn, 'perf-capacity-target', 'reading', 1,
                now=operation_time, user_id=None,
            )
        samples.append((time.perf_counter() - started) * 1000)
        actual_day = study_day(datetime.fromisoformat(due_at))
        if actual_day != due_day + timedelta(days=full_days):
            raise AssertionError(f'expected first free study day {due_day + timedelta(days=full_days)}, got {actual_day}')

    return {
        'samples': sample_count,
        'full_consecutive_days': full_days,
        'review_items_per_day': daily_limit,
        'daily_review_limit': daily_limit,
        'first_available_day_offset': full_days + 1,
        'p50_ms': round(statistics.median(samples), 2),
        'p95_ms': percentile_ms(samples),
        'max_ms': round(max(samples), 2),
    }


def percentile_ms(values: list[float]) -> float:
    if not values:
        raise ValueError('percentile requires at least one sample')
    ordered = sorted(values)
    return round(ordered[math.ceil(len(ordered) * 0.95) - 1], 2)


def measure(client: TestClient, url: str, repetitions: int = 5, *, expected_choices: int | None = None) -> dict:
    samples = []
    for _ in range(repetitions):
        started = time.perf_counter()
        response = client.get(url)
        elapsed = (time.perf_counter() - started) * 1000
        response.raise_for_status()
        if expected_choices is not None:
            tasks = response.json()['tasks']
            assert len(tasks) == expected_choices
            assert all(task['task_type'] == 'reading_choice' and task['correct_answer'] in task['options']
                       and len(set(task['options'])) == 4 for task in tasks)
        samples.append({'ms': elapsed, 'queries': int(response.headers['x-sql-queries']), 'bytes': len(response.content)})
    times = sorted(sample['ms'] for sample in samples)
    return {'url': url, 'samples': repetitions,
            'p50_ms': round(statistics.median(times), 2),
            'p95_ms': round(times[math.ceil(len(times) * .95) - 1], 2),
            'max_queries': max(sample['queries'] for sample in samples),
            'max_bytes': max(sample['bytes'] for sample in samples)}


def main() -> None:
    from api import deps
    from api.init_db import init_db
    from api.main import app

    output = Path(os.environ.get('LEARN_ENGLISH_PERFORMANCE_OUTPUT_DIR', 'work/performance'))
    output.mkdir(parents=True, exist_ok=True)
    runtime = Path(tempfile.mkdtemp(prefix='run-', dir=output))
    previous = os.environ.get('LEARN_ENGLISH_PROFILE_SQL')
    os.environ['LEARN_ENGLISH_PROFILE_SQL'] = 'true'
    try:
        with isolated_runtime(runtime):
            init_db()
            seed_library()
            seed_translation_workload(TRANSLATION_NOISE_ITEMS, ANSWER_SAMPLES)
            request_entry_probe = _ASGIRequestEntryProbe(app)
            client = TestClient(request_entry_probe)
            # Include cold initialization separately from the warm read distribution.
            cold_plan = measure(client, '/api/learning/plan', 1)
            routes = [measure(client, url) for url in (
                '/api/items?limit=50', '/api/learning/sets/perf-set/entries?limit=40',
                '/api/learning/plan', '/api/learning/progress',
                '/api/practice/today?include_tasks=false', '/api/stats?activity_only=true',
            )]
            for url in ('/api/learning/plan', '/api/learning/progress', '/api/practice/today?include_tasks=false'):
                with deps.connect() as conn:
                    before = conn.execute('SELECT SUM(revision) FROM learning_data_revisions').fetchone()[0]
                client.get(url).raise_for_status()
                with deps.connect() as conn:
                    assert conn.execute('SELECT SUM(revision) FROM learning_data_revisions').fetchone()[0] == before
            concurrent_submissions = measure_concurrent_submissions(
                client, request_entry_probe, ANSWER_SAMPLES,
            )
            first_due_day = seed_full_capacity_days(CAPACITY_DAYS, CAPACITY_PER_DAY)
            full_capacity = measure_full_capacity_schedule(
                sample_count=20,
                full_days=CAPACITY_DAYS,
                daily_limit=CAPACITY_PER_DAY,
                first_due_day=first_due_day,
            )
            # The first request materializes the queue. Time repeat opens separately;
            # run last so task writes cannot warm or invalidate the other scenarios.
            round_url = '/api/practice/today?skill=reading&limit=50'
            round_start = measure(client, round_url, 1, expected_choices=50)
            round_reopen = measure(client, round_url, 5, expected_choices=50)
            report = {
                'runtime': str(runtime.resolve()),
                'qa_database': str((runtime / 'vocab.sqlite').resolve()),
                'library_items': BASE_LIBRARY_ITEMS + TRANSLATION_NOISE_ITEMS + 1 + ANSWER_SAMPLES + CAPACITY_DAYS * CAPACITY_PER_DAY,
                'set_entries': 50000,
                'skill_states': 16020 + 1 + ANSWER_SAMPLES + CAPACITY_DAYS * CAPACITY_PER_DAY,
                'practice_tasks': 8000 + ANSWER_SAMPLES,
                'practice_results': 7000 + ANSWER_SAMPLES,
                'translation_noise_items': TRANSLATION_NOISE_ITEMS,
                'capacity_queue': {
                    'full_days': CAPACITY_DAYS,
                    'items_per_day': CAPACITY_PER_DAY,
                },
                'cold_plan': cold_plan,
                'warm_routes': routes,
                'concurrent_practice_submission': concurrent_submissions,
                'full_capacity_schedule': full_capacity,
                'reading_round_start': round_start,
                'reading_round_reopen': round_reopen,
            }
            (output / 'api.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
            print(json.dumps(report, ensure_ascii=False, indent=2))
            assert routes[0]['max_queries'] <= 12 and routes[0]['max_bytes'] <= 96 * 1024
            assert routes[1]['max_bytes'] <= 12 * 1024
            assert all(route['max_queries'] <= 100 for route in routes)
            assert concurrent_submissions['translation']['cpu_overlap_min_ms'] >= 12
    finally:
        if previous is None:
            os.environ.pop('LEARN_ENGLISH_PROFILE_SQL', None)
        else:
            os.environ['LEARN_ENGLISH_PROFILE_SQL'] = previous


if __name__ == '__main__':
    main()
