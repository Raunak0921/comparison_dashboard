from comparison import backend, prediction_service


def test_currency_formatting_preserves_full_crore_amounts():
    assert backend.format_money_cr(10_000_000) == "₹1.0000000 Cr"
    assert backend.format_money_cr(15_000_000) == "₹1.5000000 Cr"
    assert backend.format_money_cr(1_421_160_154) == "₹142.1160154 Cr"
    assert backend._insight_money(100_000) == "₹0.0100000 Cr"
    assert backend.format_money_inr(123_456.78) == "₹1,23,456.78"
    assert backend.format_money_inr(100_000) == "₹1,00,000"
    assert backend._insight_money(100_000, "rupees") == "₹1,00,000"
    assert prediction_service._money(3_435_566) == "₹0.3435566 Cr"
