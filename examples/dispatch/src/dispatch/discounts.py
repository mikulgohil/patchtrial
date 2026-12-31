"""Customer credit expires at the end of the order."""


def apply_credit(subtotal_cents: int, credit_cents: int) -> int:
    if min(subtotal_cents, credit_cents) < 0:
        raise ValueError("Negative amount")
    return subtotal_cents - credit_cents
