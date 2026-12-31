"""All amounts are in cents. Each order gets a single delivery fee."""


def delivery_fee(subtotal_cents: int, express: bool = False) -> int:
    if subtotal_cents < 0:
        raise ValueError("Negative subtotal")
    if express:
        return 1200
    if subtotal_cents > 5000:
        return 0
    return 499
