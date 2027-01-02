import sync_powerbi_relational as spr


def test_is_insured_cash_contract():
    assert spr.is_insured_cash_contract("Insured", "نقابة اطباء Cash") is True
    assert spr.is_insured_cash_contract("Insured", "Next Care نكست كير cash") is True
    assert spr.is_insured_cash_contract("Insured", "cash شركة سوميد") is True
    assert spr.is_insured_cash_contract("Insured", "Elite M A +") is True
    assert spr.is_insured_cash_contract("Cash", "Cash") is False
    assert spr.is_insured_cash_contract("Insured", "(AXA) شركة اكسا") is False
    assert spr.is_insured_cash_contract("", "Cash") is False


def test_fetch_insured_cash_discounts_uses_ttl_cache(monkeypatch):
    spr._INSURED_CASH_DISCOUNT_CACHE.clear()
    calls = {"list": 0, "hdr": 0}

    def fake_list_open():
        calls["list"] += 1
        return [
            {
                "mrn": "0000278837",
                "invoiceGuid": "inv-1",
                "episodeGuid": "ep-1",
                "isAdmitted": True,
                "isEr": False,
            }
        ]

    def fake_get_json(endpoint, params=None, timeout=25):
        calls["hdr"] += 1
        return {"PatientInvoiceGUID": "inv-1", "TotalContractDiscount": 104194.25}

    def fake_extract(hdr, inv_kind="inpatient"):
        return [], {"gross": 240327.03, "net": 142871.99, "paid": 60000.0, "rem": 82871.99}

    def fake_discounts(hdr, all_lines, iguid=""):
        return {"contract_disc": 104194.25, "applied_disc": 500.0, "items": []}

    monkeypatch.setattr(spr, "hmis_pi_list_open", fake_list_open)
    monkeypatch.setattr(spr, "_hmis_get_json", fake_get_json)
    monkeypatch.setattr(spr, "_hmis_pi_extract_lines_and_totals", fake_extract)
    monkeypatch.setattr(spr, "_hmis_pi_fetch_applied_discounts", fake_discounts)

    first = spr.fetch_insured_cash_discounts(["0000278837"], ttl_seconds=900.0)
    assert first == {"278837": 104694.25}
    assert calls["list"] == 1
    assert calls["hdr"] == 1

    # Second call within TTL must hit cache with zero HMIS calls
    second = spr.fetch_insured_cash_discounts(["278837"], ttl_seconds=900.0)
    assert second == {"278837": 104694.25}
    assert calls["list"] == 1
    assert calls["hdr"] == 1
