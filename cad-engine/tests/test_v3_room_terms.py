import unittest

from cad_engine.extraction.rooms import semantic_label


class RoomTermTests(unittest.TestCase):
    def test_spanish_room_names_after_accent_folding(self):
        self.assertEqual(semantic_label("DORMITORIO 2"), ("DORMITORIO 2", "bedroom"))
        self.assertEqual(semantic_label("Baño"), ("Baño", "bathroom"))
        self.assertEqual(semantic_label("Salón-Comedor"), ("Salón-Comedor", "living"))
        self.assertEqual(semantic_label("COCINA\n3.20x2.80"), ("COCINA", "kitchen"))

    def test_ambiguous_or_sized_text_is_not_a_room_label(self):
        self.assertIsNone(semantic_label("SALA"))
        self.assertIsNone(semantic_label("DORMITORIO 3.20x2.80"))
        self.assertEqual(semantic_label("BEDROOM"), ("BEDROOM", "bedroom"))


if __name__ == "__main__":
    unittest.main()
