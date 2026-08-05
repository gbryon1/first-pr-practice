from slugify import slugify


def test_basic():
    assert slugify("Hello World") == "hello-world"


def test_special_characters():
    assert slugify("Hello, World!") == "hello-world"


def test_leading_and_trailing_spaces():
    assert slugify("  Hello World  ") == "hello-world"
