"""Local BGE embeddings for the private desktop history index."""
import json
import sqlite3
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


_MODEL_CACHE = {}


def get_encoder(model_dir: Path):
    key = str(model_dir.resolve())
    cached = _MODEL_CACHE.get(key)
    if cached is not None:
        return cached
    tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=256)
    tokenizer.enable_padding()
    settings = ort.SessionOptions()
    settings.intra_op_num_threads = 3
    settings.inter_op_num_threads = 1
    encoder = ort.InferenceSession(
        str(model_dir / "model_quantized.onnx"), settings, providers=["CPUExecutionProvider"]
    )
    _MODEL_CACHE[key] = (tokenizer, encoder)
    return tokenizer, encoder


def handle_request(request):
    model_dir = Path(request["modelDir"])
    tokenizer, encoder = get_encoder(model_dir)

    def encode(texts):
        tokens = tokenizer.encode_batch(texts)
        inputs = {
            "input_ids": [row.ids for row in tokens],
            "attention_mask": [row.attention_mask for row in tokens],
            "token_type_ids": [row.type_ids for row in tokens],
        }
        result = encoder.run(None, {
            item.name: np.asarray(inputs[item.name], dtype=np.int64)
            for item in encoder.get_inputs()
        })[0]
        vectors = result[:, 0, :] if result.ndim == 3 else result
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        return (vectors / np.maximum(norms, 1e-12)).astype("<f4")

    documents = request["documents"]
    allowed_sessions = request.get("allowedSessionIds")
    allowed_session_set = set(allowed_sessions) if isinstance(allowed_sessions, list) else None
    current_session = request.get("currentSession")
    revoke_ids = list(request.get("revokeIds") or [])
    delete_ids = list(request.get("deleteIds") or [])

    db = sqlite3.connect(request["indexPath"], timeout=1)
    try:
        db.execute("CREATE TABLE IF NOT EXISTS vectors (id TEXT PRIMARY KEY, embedding BLOB NOT NULL)")
        db.execute(
            "CREATE TABLE IF NOT EXISTS vector_meta ("
            "id TEXT PRIMARY KEY, session_id TEXT NOT NULL DEFAULT '', time INTEGER NOT NULL DEFAULT 0, "
            "kind TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', revoked INTEGER NOT NULL DEFAULT 0)"
        )
        existing = {row[0] for row in db.execute("SELECT id FROM vectors")}
        doc_by_id = {item["id"]: item for item in documents}
        pending = [item for item in documents if item["id"] not in existing]
        for start in range(0, len(pending), 16):
            batch = pending[start:start+16]
            vectors = encode([item["text"] for item in batch])
            with db:
                db.executemany("INSERT OR IGNORE INTO vectors VALUES (?, ?)", (
                    (item["id"], vector.tobytes()) for item, vector in zip(batch, vectors)
                ))
                db.executemany(
                    "INSERT INTO vector_meta (id, session_id, time, kind, text, revoked) VALUES (?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(id) DO UPDATE SET session_id=excluded.session_id, time=excluded.time, "
                    "kind=excluded.kind, text=excluded.text, revoked=MAX(vector_meta.revoked, excluded.revoked)",
                    (
                        (
                            item["id"],
                            str(item.get("sessionId") or ""),
                            int(item.get("time") or 0),
                            str(item.get("kind") or ""),
                            str(item.get("text") or "")[:2000],
                            1 if item.get("revoked") else 0,
                        )
                        for item in batch
                    ),
                )
        # Keep metadata up to date for already-indexed docs (never delete vectors outside the current batch!).
        existing_meta_updates = [
            (
                item["id"],
                str(item.get("sessionId") or ""),
                int(item.get("time") or 0),
                str(item.get("kind") or ""),
                str(item.get("text") or "")[:2000],
                1 if item.get("revoked") else 0,
            )
            for item in documents if item["id"] in existing
        ]
        if existing_meta_updates:
            with db:
                db.executemany(
                    "INSERT INTO vector_meta (id, session_id, time, kind, text, revoked) VALUES (?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(id) DO UPDATE SET session_id=excluded.session_id, time=excluded.time, "
                    "kind=excluded.kind, text=excluded.text, revoked=MAX(vector_meta.revoked, excluded.revoked)",
                    existing_meta_updates,
                )

        revoked_count = 0
        if revoke_ids:
            with db:
                db.executemany("UPDATE vector_meta SET revoked = 1 WHERE id = ?", ((k,) for k in revoke_ids))
            revoked_count = len(revoke_ids)

        deleted_count = 0
        if delete_ids:
            with db:
                db.executemany("DELETE FROM vectors WHERE id = ?", ((k,) for k in delete_ids))
                db.executemany("DELETE FROM vector_meta WHERE id = ?", ((k,) for k in delete_ids))
            deleted_count = len(delete_ids)

        matches = []
        extra_docs = []
        if request.get("query"):
            query = encode(["为这个句子生成表示以用于检索相关文章：" + request["query"]])[0]
            active = {item["id"] for item in documents if item.get("eligible")}
            meta_map = {}
            for row in db.execute("SELECT id, session_id, time, kind, text, revoked FROM vector_meta"):
                meta_map[row[0]] = row
            for key, embedding in db.execute("SELECT id, embedding FROM vectors"):
                in_active = key in active
                meta = meta_map.get(key)
                in_persisted_allowed = (
                    not in_active
                    and allowed_session_set is not None
                    and meta is not None
                    and meta[1] in allowed_session_set
                    and meta[1] != current_session
                    and meta[5] == 0
                )
                if in_active or in_persisted_allowed:
                    similarity = float(np.dot(query, np.frombuffer(embedding, dtype="<f4")))
                    matches.append((key, similarity))
            matches.sort(key=lambda item: -item[1])
            for key, _sim in matches[:8]:
                if key not in doc_by_id and key in meta_map:
                    _id, sid, ts, kind, text, rev = meta_map[key]
                    extra_docs.append({
                        "id": _id,
                        "sessionId": sid,
                        "time": ts,
                        "kind": kind,
                        "text": text,
                        "revoked": bool(rev),
                    })
        total_indexed = db.execute("SELECT COUNT(*) FROM vectors").fetchone()[0]
        return {
            "indexed": total_indexed,
            "batchSize": len(doc_by_id),
            "revokedCount": revoked_count,
            "deletedCount": deleted_count,
            "matches": matches[:8],
            "extraDocs": extra_docs,
        }
    finally:
        db.close()


def main():
    if "--serve" in sys.argv:
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            try:
                req = json.loads(raw)
                res = handle_request(req)
                res["reqId"] = req.get("reqId")
            except Exception as exc:
                res = {"error": str(exc), "matches": [], "extraDocs": []}
            sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        return
    request = json.load(sys.stdin)
    print(json.dumps(handle_request(request), ensure_ascii=False))


if __name__ == "__main__":
    main()

