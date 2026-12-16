-- Keep a span's OTLP status message (why a failed span failed), as `otel_spans.status_message`
-- held it. The trace page's step inspector and get_span show it beside the error type. Additive and
-- safe to run again: rows written before read it as null.
ALTER TABLE spans {on_cluster} ADD COLUMN IF NOT EXISTS status_message Nullable(String) AFTER status_code;
