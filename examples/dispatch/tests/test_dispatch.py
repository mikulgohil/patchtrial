from unittest import TestCase

from dispatch import apply_credit, delivery_fee, invoice


class DeliveryTests(TestCase):
    def test_free_delivery_includes_the_threshold(self):
        self.assertEqual(delivery_fee(5000), 0)

    def test_under_minimum(self):
        self.assertEqual(delivery_fee(4999), 499)

    def test_express_always_costs_extra(self):
        self.assertEqual(delivery_fee(8500, True), 1200)


class CreditTests(TestCase):
    def test_excess_credit_stops_at_zero(self):
        self.assertEqual(apply_credit(2000, 3000), 0)

    def test_unused_credit_does_not_cover_delivery(self):
        self.assertEqual(invoice([(900, 2)], 2500), 499)

    def test_negative_credit_is_invalid(self):
        with self.assertRaises(ValueError):
            apply_credit(1000, -1)

    def test_eligibility_before_credit(self):
        self.assertEqual(invoice([(2000, 2), (1001, 1)], 300), 4701)
