"""M6 procedural inspection imagery and rule-based analyzer."""
import base64
import hashlib
import struct
from collections import Counter
from app.inspection import CATALOG, catalog
from app.registry import registry


def test_catalog_is_deterministic_labelled_and_balanced():
    c = catalog.__wrapped__()
    assert c == catalog.__wrapped__()  # seeded: identical bytes, ids and analysis on regeneration
    items = c['images']
    assert len(items) == 16 and len({i['image']['image_id'] for i in items}) == 16
    assert Counter(i['image']['asset_code'][7] for i in items) == {'1': 4, '2': 4, '3': 4, '4': 4}
    assert Counter(i['annotation']['defect_class'] == 'healthy' for i in items) == {True: 8, False: 8}
    assert {i['image']['image_type'] for i in items} == {'RGB', 'thermal'}
    codes = {a['asset_code'] for a in registry()[0]}
    for i in items:
        img, ann = i['image'], i['annotation']
        assert img['asset_code'] in codes and img['provenance'] == 'synthetic_generated'
        data = base64.b64decode(i['png_base64'])
        assert data[:8] == b'\x89PNG\r\n\x1a\n' and struct.unpack('>II', data[16:24]) == (512, 512)
        assert hashlib.sha256(data).hexdigest() == img['checksum_sha256']
        assert (ann['box'] is None) == (ann['defect_class'] == 'healthy')
        assert ann['review_status'] == 'auto_generated_unreviewed'


def test_analyzer_is_rule_based_and_disclosed():
    c = catalog()
    assert c['evaluation']['accuracy'] == 1.0
    assert 'not an accuracy claim' in c['evaluation']['note']
    for i in c['images']:
        assert i['analysis']['method'] == 'rule_based_image_statistics_v1'
        assert 'not a trained detector' in i['analysis']['limitations']
    assert len(CATALOG) == 16
