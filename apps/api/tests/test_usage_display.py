from decimal import Decimal

import pytest

from eap_api.usage import format_credits


@pytest.mark.parametrize(
    ("amount", "expected"),
    [
        (Decimal("8361.3890"), "8,361"),
        (Decimal(10000), "10,000"),
        (Decimal("1234567.5"), "1,234,568"),
        (Decimal("9.876"), "9.88"),
        (Decimal("0.0100"), "0.01"),
        (Decimal(0), "0.00"),
        (Decimal("-12.5"), "-13"),
    ],
)
def test_format_credits_keeps_thousands_and_drops_cents_for_large_balances(
    amount: Decimal, expected: str
) -> None:
    assert format_credits(amount) == expected
