"""Pure portfolio accounting, independent of database and HTTP."""
from decimal import Decimal, ROUND_HALF_UP

def rupiah(value):
    return int(value.quantize(Decimal('1'), rounding=ROUND_HALF_UP))

def position(trades, quote=None):
    quantity = Decimal(0)
    cost = Decimal(0)
    realized = Decimal(0)
    cash_delta = 0
    for trade in trades:
        units = Decimal(str(trade.quantity))
        gross = int(trade.gross_idr)
        fee = int(trade.fee_idr)
        if units <= 0 or gross <= 0 or fee < 0:
            raise ValueError('Invalid trade values')
        if trade.side == 'buy':
            quantity += units
            cost += gross + fee
            cash_delta -= gross + fee
        elif trade.side == 'sell':
            if units > quantity or fee > gross:
                raise ValueError('Invalid sale')
            released = cost if units == quantity else cost * units / quantity
            quantity -= units
            cost -= released
            realized += gross - fee - released
            cash_delta += gross - fee
        else:
            raise ValueError('Invalid trade side')
    value = quantity * Decimal(str(quote)) if quote is not None else None
    return {
        'quantity': str(quantity),
        'cost_idr': rupiah(cost),
        'realized_idr': rupiah(realized),
        'cash_delta_idr': cash_delta,
        'market_value_idr': rupiah(value) if value is not None else None,
        'unrealized_idr': rupiah(value-cost) if value is not None else None,
    }
