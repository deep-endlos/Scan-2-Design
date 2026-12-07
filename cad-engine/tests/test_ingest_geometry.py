import unittest

from shapely import LineString, Point, Polygon, box
from shapely.affinity import rotate, translate

from cad_engine.geometry.planar import (
    SpatialIndex, distance, duplicate_geometry, intersection, merge_collinear, oriented_footprint,
    overlap_ratio, polygonize_lines, repair_geometry, snap_to_reference, validity_reason,
)


class PlanarGeometryTests(unittest.TestCase):
    def test_spatial_index_distance_and_exact_intersections(self):
        crossing = LineString([(5, -1), (5, 1)])
        near = LineString([(1, 2), (3, 2)])
        line = LineString([(0, 0), (10, 0)])
        far = LineString([(100, 100), (100, 110)])
        index = SpatialIndex((far, near, crossing, line))
        self.assertEqual(index.intersecting(line), (2, 3))
        self.assertEqual(index.within(line, 2), (1, 2, 3))
        self.assertEqual(SpatialIndex([]).intersecting(line), ())
        self.assertEqual(intersection(line, crossing), Point(5, 0))
        self.assertEqual(distance(line, near), 2)

    def test_controlled_snap(self):
        line = LineString([(0.1, 0), (10, 0)])
        self.assertEqual(snap_to_reference(line, Point(0, 0), 0.2), LineString([(0, 0), (10, 0)]))
        self.assertEqual(snap_to_reference(line, Point(0, 0), 0.05), line)
        with self.assertRaises(ValueError):
            snap_to_reference(line, Point(0, 0), float("nan"))

    def test_collinear_merge_preserves_t_junction_and_bends(self):
        segments = [LineString([(a, 0), (b, 0)]) for a, b in [(0, 4), (3, 7), (7, 10)]]
        self.assertEqual(merge_collinear(segments), (LineString([(0, 0), (10, 0)]),))
        result = merge_collinear([*segments, LineString([(5, 0), (5, 4), (7, 5)])])
        self.assertEqual(result, (
            LineString([(0, 0), (5, 0)]), LineString([(5, 0), (5, 4)]),
            LineString([(5, 0), (10, 0)]), LineString([(5, 4), (7, 5)]),
        ))
        self.assertEqual(merge_collinear([]), ())

    def test_polygonization_and_validity(self):
        linework = [LineString([(0, 0), (8, 0), (8, 4), (0, 4), (0, 0)]), LineString([(8, 2), (10, 2)])]
        polygonized = polygonize_lines(linework)
        self.assertEqual(len(polygonized.polygons.geoms), 1)
        self.assertEqual(polygonized.polygons.area, 32)
        self.assertEqual(polygonized.dangles.length, 2)
        self.assertTrue(polygonize_lines([]).polygons.is_empty)
        bowtie = Polygon([(0, 0), (1, 1), (1, 0), (0, 1)])
        self.assertIn("Self-intersection", validity_reason(bowtie))
        self.assertIsNone(validity_reason(repair_geometry(bowtie)))

    def test_footprint_overlap_and_duplicates(self):
        mask = rotate(box(0, 0, 2, 6), 30)
        self.assertAlmostEqual(oriented_footprint(mask).area, 12)
        self.assertIsNone(oriented_footprint(LineString([(0, 0), (1, 1)])))
        self.assertAlmostEqual(overlap_ratio(box(0, 0, 2, 2), box(1, 0, 3, 2)), 1 / 3)
        self.assertTrue(duplicate_geometry(mask, mask.reverse(), 0))
        self.assertTrue(duplicate_geometry(mask, translate(mask, xoff=0.1), 0.11))
        self.assertFalse(duplicate_geometry(mask, translate(mask, xoff=0.1), 0.05))
