"""Durable local jobs. No footage, tokens or artifacts leave the workstation."""
import hashlib
import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path


class Store:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.connect() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY, request_key TEXT UNIQUE NOT NULL,
                spec_hash TEXT NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL,
                created REAL NOT NULL, updated REAL NOT NULL,
                prompt_id TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0,
                result TEXT, error TEXT)''')

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.root / 'jobs.sqlite3', timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def decode(row):
        if row is None:
            raise KeyError('job_not_found')
        obj = dict(row)
        obj['spec'] = json.loads(obj['spec'])
        obj['result'] = json.loads(obj['result']) if obj['result'] else None
        obj['cancel_requested'] = bool(obj['cancel_requested'])
        return obj

    def get(self, job_id):
        with self.connect() as db:
            return self.decode(db.execute('SELECT * FROM jobs WHERE id=?', (job_id,)).fetchone())

    def start(self, key, spec):
        body = json.dumps(spec, sort_keys=True, separators=(',', ':'), allow_nan=False)
        digest = hashlib.sha256(body.encode()).hexdigest()
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT * FROM jobs WHERE request_key=?', (key,)).fetchone()
            if old:
                if old['spec_hash'] != digest:
                    raise ValueError('idempotency_key_conflict')
                return self.decode(old)
            job_id, now = str(uuid.uuid4()), time.time()
            db.execute('INSERT INTO jobs (id,request_key,spec_hash,spec,state,created,updated) VALUES (?,?,?,?,?,?,?)',
                       (job_id, key, digest, body, 'queued', now, now))
        return self.get(job_id)

    def update(self, job_id, **fields):
        allowed = {'state', 'prompt_id', 'cancel_requested', 'result', 'error'}
        if not fields or not set(fields) <= allowed:
            raise ValueError('invalid_job_update')
        if 'result' in fields:
            fields['result'] = json.dumps(fields['result'], allow_nan=False)
        fields['updated'] = time.time()
        with self.connect() as db:
            db.execute('UPDATE jobs SET ' + ','.join(k + '=?' for k in fields) + ' WHERE id=?',
                       (*fields.values(), job_id))
        return self.get(job_id)

    def cancel(self, job_id):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            job = self.decode(db.execute('SELECT * FROM jobs WHERE id=?', (job_id,)).fetchone())
            if job['state'] in {'succeeded', 'failed', 'canceled'}:
                return job
            state = 'canceled' if job['state'] == 'queued' else job['state']
            db.execute('UPDATE jobs SET state=?,cancel_requested=1,updated=? WHERE id=?',
                       (state, time.time(), job_id))
        return self.get(job_id)

    def complete(self, job_id, result):
        # Cancellation and successful publication share one serialization point.
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            job = self.decode(db.execute('SELECT * FROM jobs WHERE id=?', (job_id,)).fetchone())
            state = 'canceled' if job['cancel_requested'] else 'succeeded'
            db.execute('UPDATE jobs SET state=?,result=?,error=NULL,updated=? WHERE id=?',
                       (state, json.dumps(result, allow_nan=False) if state == 'succeeded' else None,
                        time.time(), job_id))
        return self.get(job_id)

    def recover(self):
        # A process death after POST but before recording its response is ambiguous.
        # Never replay it. A known prompt_id can be polled safely after restart.
        with self.connect() as db:
            db.execute("UPDATE jobs SET state='outcome_unknown',error='worker_restart_during_submission',updated=? WHERE state='submitting'", (time.time(),))
            db.execute("UPDATE jobs SET state='failed',error='worker_interrupted_local_render',updated=? WHERE state='processing'", (time.time(),))

    def next(self, allow_new):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            # Keep the single GPU lane occupied until the submitted job settles.
            row = db.execute("SELECT * FROM jobs WHERE state IN ('running','outcome_unknown') ORDER BY created LIMIT 1").fetchone()
            if row:
                return self.decode(row)
            if not allow_new:
                return None
            row = db.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created LIMIT 1").fetchone()
            if row:
                db.execute("UPDATE jobs SET state='processing',updated=? WHERE id=?", (time.time(), row['id']))
                row = dict(row)
                row['state'] = 'processing'
                return self.decode(row)
        return None
