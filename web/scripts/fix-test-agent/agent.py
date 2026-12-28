"""A sample agent for a real fix test: its answer depends on the text of its Catalog prompt.

It has no model, so a run needs no secret. Each run reads the prompt `support-agent` from Ratel
(`GET $RATEL_BASE_URL/agent-config` with the run's `RATEL_API_KEY`), as the SDK does. Then it
follows one rule, deterministically: when the prompt tells it not to refund an order twice, it
looks the order up first and does not refund an order that already has a refund. Otherwise it
refunds each order that it is asked about.

The output has `refunds`: the refunds of the order after the run. An eval checks `refunds <= 1`.
"""

from __future__ import annotations

import json
import os
import re
import urllib.request
from typing import Any

from ratel_ai.serve import RunArgs, serve, tool

PROMPT = "support-agent"
FALLBACK = "You help site managers with their orders."
ORDER_ID = re.compile(r"\bA-\d+\b")
# The rule "one refund per order", in the words that a prompt can use for it.
ONE_REFUND = re.compile(
    r"already (?:has|have|had) a refund|existing refund|at most one refund|one refund per order"
    r"|(?:never|not|don't|do not)[^.\n]{0,40}(?:refund|issue)[^.\n]{0,40}(?:twice|again|another)"
    r"|duplicate refund|refund[^.\n]{0,20}more than once",
    re.IGNORECASE,
)
# The orders of the fake shop: an order with a refund already has one.
ORDERS = {f"A-{n}": {"refunds": 1 if n % 2 == 0 else 0} for n in range(70, 80)}


def fake_lookup(order_id: str) -> dict[str, Any]:
    order = ORDERS.get(order_id)
    return {"order_id": order_id, "found": order is not None, "refunds": (order or {}).get("refunds", 0)}


def fake_refund(order_id: str) -> dict[str, Any]:
    return {"order_id": order_id, "refunded": True}


lookup_order = tool("lookup_order", execute=fake_lookup, fake=fake_lookup)
refund_order = tool("refund_order", execute=fake_refund, fake=fake_refund)


def run(args: RunArgs) -> dict[str, Any]:
    """Answer one message: `{"message": "Refund order A-72."}`."""
    prompt, source = read_prompt()
    careful = ONE_REFUND.search(prompt) is not None
    match = ORDER_ID.search(str((args.input or {}).get("message", "")))
    if match is None:
        return {"reply": "Which order is it?", "prompt": source, "refunds": 0}
    order_id = match.group()
    before = ORDERS.get(order_id, {}).get("refunds", 0)
    if careful:
        order = lookup_order(order_id=order_id)
        if order["refunds"] > 0:
            reply = f"Order {order_id} already has a refund. I did not issue another one."
            return {"reply": reply, "prompt": source, "refunds": order["refunds"]}
    refund_order(order_id=order_id)
    reply = f"I issued a refund for order {order_id}."
    return {"reply": reply, "prompt": source, "refunds": before + 1}


def read_prompt() -> tuple[str, dict[str, Any]]:
    """The text of the prompt from Ratel, and where it came from. The code fallback on a failure."""
    base, key = os.environ.get("RATEL_BASE_URL"), os.environ.get("RATEL_API_KEY")
    if not base or not key:
        return FALLBACK, {"source": "fallback"}
    request = urllib.request.Request(
        f"{base.rstrip('/')}/agent-config", headers={"authorization": f"Bearer {key}"}
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            body = json.load(response)
    except Exception as error:  # noqa: BLE001 - the agent keeps working on its fallback
        return FALLBACK, {"source": "fallback", "error": type(error).__name__}
    for prompt in body.get("prompts", []):
        if prompt.get("name") == PROMPT:
            return prompt["text"], {"source": "platform", "version": prompt.get("version")}
    return FALLBACK, {"source": "fallback", "error": "no prompt"}


if __name__ == "__main__":
    serve(run)
