from .fees import delivery_fee
from .discounts import apply_credit


def invoice(lines, credit_cents=0, express=False):
    subtotal = sum(price * count for price, count in lines)
    return delivery_fee(subtotal, express) + apply_credit(subtotal, credit_cents)
