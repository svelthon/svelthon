"""A layout whose `load` is a binding its JavaScript module binds again, which `__js__` brings."""

__js__ = {"./rebinding.js": ["load"]}
