import datetime as dt
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import monitor


class MonitorTests(unittest.TestCase):
    def test_parse_campground_id(self):
        self.assertEqual(monitor.parse_campground_id("232447"), "232447")
        self.assertEqual(monitor.parse_campground_id(232450), "232450")
        self.assertEqual(
            monitor.parse_campground_id(
                "https://www.recreation.gov/camping/campgrounds/232449?tab=info"
            ),
            "232449",
        )
        with self.assertRaises(ValueError):
            monitor.parse_campground_id("not-a-campground")

    def test_iter_months_cross_year(self):
        months = monitor.iter_months(dt.date(2026, 11, 20), dt.date(2027, 2, 3))
        self.assertEqual(
            months,
            [
                dt.date(2026, 11, 1),
                dt.date(2026, 12, 1),
                dt.date(2027, 1, 1),
                dt.date(2027, 2, 1),
            ],
        )

    def test_whole_campground_consecutive_and_direct_site_link(self):
        campsites = {
            "90001": {
                "site": "012",
                "loop": "Loop A",
                "campsite_type": "STANDARD NONELECTRIC",
                "campsite_reserve_type": "Site-Specific",
                "max_num_people": 6,
                "availabilities": {
                    "2027-07-16T00:00:00Z": "Available",  # Fri
                    "2027-07-17T00:00:00Z": "Available",  # Sat
                    "2027-07-18T00:00:00Z": "Reserved",   # Sun
                },
            },
            "90002": {
                "site": "013",
                "loop": "Loop A",
                "campsite_type": "STANDARD NONELECTRIC",
                "campsite_reserve_type": "Site-Specific",
                "availabilities": {
                    "2027-07-16T00:00:00Z": "Available",  # Only 1 night
                    "2027-07-17T00:00:00Z": "Reserved",
                },
            },
            "90003": {
                "site": "G1",
                "loop": "Group",
                "campsite_type": "GROUP TENT ONLY AREA NONELECTRIC",
                "campsite_reserve_type": "Group",
                "availabilities": {
                    "2027-07-16T00:00:00Z": "Available",
                    "2027-07-17T00:00:00Z": "Available",
                },
            },
        }
        watch = {
            "id": "w1",
            "name": "Yosemite Test",
            "start_date": "2027-07-15",
            "end_date": "2027-07-20",
            "nights": 2,
            "checkin_days": [4, 5],  # Fri/Sat
            "equipment": "any",
            "exclude_group": True,
            "specific_sites": [],
        }
        matches = monitor.find_consecutive_matches(
            watch, "232447", "Upper Pines Campground", campsites, today=dt.date(2027, 1, 1)
        )
        self.assertEqual(len(matches), 1)
        m = matches[0]
        self.assertEqual(m.campsite_id, "90001")
        self.assertEqual(m.site, "012")
        self.assertEqual(m.check_in, "2027-07-16")
        self.assertEqual(m.check_out, "2027-07-18")
        self.assertEqual(m.site_url, "https://www.recreation.gov/camping/campsites/90001")

    def test_optional_specific_site_filter(self):
        campsites = {
            "111": {
                "site": "007",
                "loop": "Loop A",
                "campsite_type": "TENT ONLY NONELECTRIC",
                "campsite_reserve_type": "Site-Specific",
                "availabilities": {"2027-08-01T00:00:00Z": "Available"},
            },
            "222": {
                "site": "008",
                "loop": "Loop A",
                "campsite_type": "TENT ONLY NONELECTRIC",
                "campsite_reserve_type": "Site-Specific",
                "availabilities": {"2027-08-01T00:00:00Z": "Available"},
            },
        }
        watch = {
            "id": "w2",
            "name": "Specific",
            "start_date": "2027-08-01",
            "end_date": "2027-08-02",
            "nights": 1,
            "specific_sites": ["7"],  # Matches "007"
        }
        matches = monitor.find_consecutive_matches(
            watch, "232450", "Lower Pines", campsites, today=dt.date(2027, 1, 1)
        )
        self.assertEqual([m.campsite_id for m in matches], ["111"])

    def test_dedup_cooldown(self):
        m = monitor.Match(
            watch_id="w1",
            watch_name="Test",
            campground_id="232447",
            campground_name="Upper Pines",
            campsite_id="90001",
            site="012",
            loop="Loop A",
            campsite_type="STANDARD NONELECTRIC",
            reserve_type="Site-Specific",
            check_in="2027-07-16",
            check_out="2027-07-18",
            nights=2,
            max_people=6,
            site_url="https://www.recreation.gov/camping/campsites/90001",
            campground_url="https://www.recreation.gov/camping/campgrounds/232447",
        )
        now = dt.datetime(2027, 6, 1, 12, 0, tzinfo=dt.timezone.utc)
        recent = {m.dedup_key: (now - dt.timedelta(minutes=30)).isoformat()}
        fresh, _ = monitor.filter_new_matches([m], recent, now, cooldown_minutes=180)
        self.assertEqual(fresh, [])

        old = {m.dedup_key: (now - dt.timedelta(minutes=240)).isoformat()}
        fresh2, _ = monitor.filter_new_matches([m], old, now, cooldown_minutes=180)
        self.assertEqual(len(fresh2), 1)

    def test_email_contains_exact_campsite_link(self):
        m = monitor.Match(
            watch_id="w1",
            watch_name="Test",
            campground_id="232447",
            campground_name="Upper Pines Campground",
            campsite_id="90001",
            site="042",
            loop="Loop 2",
            campsite_type="STANDARD NONELECTRIC",
            reserve_type="Site-Specific",
            check_in="2027-07-16",
            check_out="2027-07-18",
            nights=2,
            max_people=6,
            site_url="https://www.recreation.gov/camping/campsites/90001",
            campground_url="https://www.recreation.gov/camping/campgrounds/232447",
        )
        subject, plain, html_body = monitor.build_email_content([m], 10, "2027-06-01 09:00 PDT")
        self.assertIn("1 个空余营位", subject)
        self.assertIn("https://www.recreation.gov/camping/campsites/90001", plain)
        self.assertIn("https://www.recreation.gov/camping/campsites/90001", html_body)
        self.assertIn("营位 #042", html_body)


if __name__ == "__main__":
    unittest.main()
