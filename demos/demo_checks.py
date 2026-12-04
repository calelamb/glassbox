import unittest

from sample_project import calculate_total


class ProjectChecks(unittest.TestCase):
    def test_total_is_kept_in_integer_cents(self):
        self.assertEqual(calculate_total(125, 7), 875)

    def test_refuses_negative_quantity(self):
        with self.assertRaises(ValueError):
            calculate_total(125, -1)


if __name__ == "__main__":
    unittest.main()
