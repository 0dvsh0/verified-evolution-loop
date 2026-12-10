# Sandbox workspace seed

This directory seeds the writable `/workspace` of every new session sandbox.

Scratch edits here are allowed. Nothing here is committed, patched, or
published until it passes through the `guarded_mutate` workflow tool
(deterministic diff probe → consequence-blind audit → human approval when
ambiguous).
