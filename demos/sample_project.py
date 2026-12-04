"""A small project tested by the scripted developer agent."""


def calculate_total(cents, quantity):
    if cents < 0 or quantity < 0:
        raise ValueError("price and quantity must be nonnegative")
    return cents * quantity
