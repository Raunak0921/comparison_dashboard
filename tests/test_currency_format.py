from comparison import backend, prediction_service


def test_currency_formatting_preserves_full_crore_amounts():
    assert backend.format_money_cr(10_000_000) == "₹1 Cr"
    assert backend.format_money_cr(15_000_000) == "₹1.5 Cr"
    assert backend.format_money_cr(1_421_160_154) == "₹142.1160154 Cr"
    assert backend._insight_money(100_000) == "₹0.01 Cr"
    assert prediction_service._money(3_435_566) == "₹0.3435566 Cr"
