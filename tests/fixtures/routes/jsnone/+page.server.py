"""A route whose `load` is JavaScript's, which `__js__` brings, and which it exports as nothing."""

__js__ = {"./loaders.js": ["load"]}
