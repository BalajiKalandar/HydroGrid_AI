"""Procedural synthetic inspection imagery and a rule-based analyzer (spec 03/05 MVP).

16 deterministic images (2 healthy + 2 defect per phase, RGB and thermal) drawn with NumPy from seeded
streams, with ground-truth annotations. The analyzer uses simple image statistics (darkness, hue,
thermal contrast); it is not a trained model and makes no structural, thermal or safety diagnosis.
Thermal images are 8-bit grayscale with a documented linear temperature scale. Images are 512 px
(MVP deviation from the 1024 px target to keep transfer small).
"""
import base64
import hashlib
import struct
import zlib
from functools import lru_cache
from uuid import UUID, uuid5
import numpy as np
from .registry import identity

NAMESPACE = UUID('7760d429-7d92-5ab8-b5b6-e4d56987625f')
SIZE = 512
THERMAL_MIN_C, THERMAL_MAX_C = 20.0, 100.0  # gray 0..255 maps linearly to this range
ANALYZER_VERSION = 'rule_based_image_statistics_v1'
TIMESTAMP = '2025-03-01T05:00:00Z'

# (key, asset code, image type, defect class or 'healthy', severity, component)
CATALOG = [
    ('p1-dam-upper-healthy', 'HG001-P1-DAM001', 'RGB', 'healthy', None, 'upstream concrete face'),
    ('p1-dam-upper-crack', 'HG001-P1-DAM001', 'RGB', 'crack', 'moderate', 'upstream concrete face'),
    ('p1-dam-lower-healthy', 'HG001-P1-DAM002', 'RGB', 'healthy', None, 'downstream embankment face'),
    ('p1-dam-lower-seepage', 'HG001-P1-DAM002', 'RGB', 'seepage', 'minor', 'downstream embankment face'),
    ('p2-fpv-block1-healthy', 'HG001-P2-FPV001', 'thermal', 'healthy', None, 'PV module string'),
    ('p2-fpv-block2-hotspot', 'HG001-P2-FPV002', 'thermal', 'hotspot', 'major', 'PV module string'),
    ('p2-fpv-block3-healthy', 'HG001-P2-FPV003', 'RGB', 'healthy', None, 'PV module surface'),
    ('p2-fpv-block4-soiling', 'HG001-P2-FPV004', 'RGB', 'soiling', 'minor', 'PV module surface'),
    ('p3-main-trf-healthy', 'HG001-P3-TRF001', 'thermal', 'healthy', None, 'transformer tank and bushings'),
    ('p3-dist-trf-hotspot', 'HG001-P3-TRF002', 'thermal', 'hotspot', 'major', 'LV bushing connection'),
    ('p3-dist-trf2-healthy', 'HG001-P3-TRF003', 'thermal', 'healthy', None, 'transformer tank and bushings'),
    ('p3-feeder-corrosion', 'HG001-P3-FDR001', 'RGB', 'corrosion', 'moderate', 'steel pole structure'),
    ('p4-pump1-healthy', 'HG001-P4-PMP001', 'thermal', 'healthy', None, 'pump and motor bearings'),
    ('p4-pump2-hotspot', 'HG001-P4-PMP002', 'thermal', 'hotspot', 'moderate', 'motor drive-end bearing'),
    ('p4-pipeline-healthy', 'HG001-P4-RPL001', 'RGB', 'healthy', None, 'return pipeline joint'),
    ('p4-pipeline-leak', 'HG001-P4-RPL001', 'RGB', 'leak', 'major', 'return pipeline joint'),
]


def _rng(key):
    return np.random.Generator(np.random.PCG64(int.from_bytes(hashlib.sha256(f'1001/inspection/{key}'.encode()).digest()[:8], 'little')))


def png(pixels):
    """Minimal PNG encoder for uint8 gray (H,W) or RGB (H,W,3) arrays."""
    h, w = pixels.shape[:2]
    color = 2 if pixels.ndim == 3 else 0
    raw = b''.join(b'\x00' + row.tobytes() for row in pixels.astype(np.uint8))
    chunk = lambda tag, data: struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, color, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def _smooth(rng, scale=6):
    small = rng.normal(0, 1, (SIZE // 32, SIZE // 32))
    return np.kron(small, np.ones((32, 32)))[:SIZE, :SIZE] * scale


def _draw(key, asset_type, image_type, defect):
    """Return (pixels, box) where box=[x, y, w, h] of the defect (None if healthy)."""
    r = _rng(key)
    yy, xx = np.mgrid[0:SIZE, 0:SIZE]
    box = None
    if image_type == 'thermal':
        temp = 32 + _smooth(r, 1.5) + r.normal(0, 0.3, (SIZE, SIZE))
        temp[96:416, 96:416] += 12  # equipment body warmer than background
        if defect == 'hotspot':
            cx, cy = int(r.integers(160, 352)), int(r.integers(160, 352))
            temp += 30 * np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * 14 ** 2))
            box = [cx - 30, cy - 30, 60, 60]
        gray = np.clip((temp - THERMAL_MIN_C) / (THERMAL_MAX_C - THERMAL_MIN_C) * 255, 0, 255)
        return gray.astype(np.uint8), box
    base = {'DAM': (150, 148, 140), 'FPV': (40, 70, 120), 'FDR': (125, 128, 132), 'RPL': (95, 100, 105)}[asset_type]
    img = np.ones((SIZE, SIZE, 3)) * base + _smooth(r, 5)[..., None] + r.normal(0, 4, (SIZE, SIZE, 3))
    if asset_type == 'FPV':
        img[(xx % 64 < 2) | (yy % 96 < 2)] = (200, 200, 205)  # module frames
    if asset_type == 'RPL':
        img[200:312, :] = (70, 75, 82)  # pipe
    if defect == 'crack':
        x, y, points = int(r.integers(120, 200)), 60, []
        while y < 450:
            x = int(np.clip(x + r.integers(-3, 4), 20, SIZE - 20)); y += 2; points.append((x, y))
            img[y - 2:y + 1, x - 1:x + 2] = (35, 35, 35)
        xs = [p[0] for p in points]
        box = [min(xs) - 3, 60, max(xs) - min(xs) + 6, 392]
    elif defect == 'seepage':
        blob = np.exp(-(((xx - 300) / 90) ** 2 + ((yy - 360) / 60) ** 2))
        img = img * (1 - 0.45 * blob[..., None]) + blob[..., None] * np.array([0, 15, 45])
        box = [210, 300, 180, 120]
    elif defect == 'soiling':
        for _ in range(9):
            cx, cy = int(r.integers(80, 430)), int(r.integers(80, 430))
            patch = np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * 28 ** 2))[..., None]
            img = img * (1 - 0.8 * patch) + patch * 0.8 * np.array([150, 115, 70])
        box = [60, 60, 392, 392]
    elif defect == 'corrosion':
        mask = (_smooth(_rng(key + '/mask'), 1) > 0.6) & (r.random((SIZE, SIZE)) < 0.7)
        img[mask] = img[mask] * 0.2 + np.array([170, 85, 35]) * 0.8
        ys, xs = np.nonzero(mask)
        box = [int(xs.min()), int(ys.min()), int(xs.max() - xs.min()), int(ys.max() - ys.min())]
    elif defect == 'leak':
        plume = np.exp(-(((xx - 256) / 95) ** 2 + ((yy - 360) / 130) ** 2)) * (yy > 290)  # water jet and wetted ground
        img = img * (1 - 0.65 * plume[..., None]) + plume[..., None] * np.array([5, 25, 70])
        box = [161, 290, 190, 222]
    return np.clip(img, 0, 255).astype(np.uint8), box


def analyze(pixels, image_type, asset_type):
    """Rule-based classification from image statistics; returns predicted class, features and box."""
    if image_type == 'thermal':
        temp = THERMAL_MIN_C + pixels.astype(float) / 255 * (THERMAL_MAX_C - THERMAL_MIN_C)
        # Localized hot spot relative to the component itself (p90 ~ body temperature), not the background.
        body, peak = float(np.percentile(temp, 90)), float(np.percentile(temp, 99.95))
        features = {'median_c': float(np.median(temp)), 'body_p90_c': body, 'peak_c': peak, 'delta_c': peak - body,
                    'hot_pixel_fraction': float((temp > body + 12).mean())}
        predicted = 'hotspot' if peak - body > 12 else 'healthy'
    else:
        rgb = pixels.astype(float)
        lum = rgb.mean(axis=2)
        median = float(np.median(lum))
        r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
        features = {
            'dark_fraction': float((lum < 0.45 * median).mean()),
            'rust_fraction': float(((r - b > 60) & (r > g) & (g > b)).mean()),
            'wet_fraction': float(((b > r + 25) & (lum < 0.85 * median)).mean()),
            'brown_fraction': float(((r > b + 15) & (g > b)).mean()),
        }
        if asset_type == 'FPV':
            predicted = 'soiling' if features['brown_fraction'] > 0.03 else 'healthy'
        elif features['rust_fraction'] > 0.01:
            predicted = 'corrosion'
        elif features['wet_fraction'] > 0.02:
            predicted = 'leak' if asset_type == 'RPL' else 'seepage'
        elif features['dark_fraction'] > 0.002:
            predicted = 'crack'
        else:
            predicted = 'healthy'
    return predicted, features


@lru_cache(maxsize=1)
def catalog():
    """Images (base64 PNG), metadata, ground-truth annotations, analyzer output and MVP evaluation."""
    items, correct, confusion = [], 0, {}
    for key, code, image_type, defect, severity, component in CATALOG:
        asset_type = code[9:12]
        pixels, box = _draw(key, asset_type, image_type, defect)
        data = png(pixels)
        image_id = str(uuid5(NAMESPACE, f'inspection-image/{key}'))
        predicted, features = analyze(pixels, image_type, asset_type)
        correct += predicted == defect
        confusion[f'{defect}->{predicted}'] = confusion.get(f'{defect}->{predicted}', 0) + 1
        items.append({
            'image': {'image_id': image_id, 'inspection_id': str(uuid5(NAMESPACE, f'inspection/{code}/{TIMESTAMP}')),
                      'asset_id': identity(code), 'asset_code': code, 'case_id': 'HG-001', 'scenario_id': None,
                      'simulation_run_id': None, 'timestamp_utc': TIMESTAMP, 'image_type': image_type,
                      'width_px': SIZE, 'height_px': SIZE, 'media_type': 'image/png',
                      'camera_parameters': {'synthetic': True, **({'thermal_scale_c': [THERMAL_MIN_C, THERMAL_MAX_C], 'encoding': 'gray8_linear'} if image_type == 'thermal' else {'encoding': 'rgb8'})},
                      'generation_method': 'procedural_numpy_v1', 'source_image_id': None, 'event_id': None,
                      'provenance': 'synthetic_generated', 'checksum_sha256': hashlib.sha256(data).hexdigest(), 'schema_version': '1.0.0'},
            'annotation': {'annotation_id': str(uuid5(NAMESPACE, f'annotation/{key}')), 'image_id': image_id, 'defect_class': defect,
                           'component_name': component, 'severity_class': severity, 'box': box, 'mask_ref': None, 'visibility': 'visible',
                           'source': 'procedural_ground_truth', 'review_status': 'auto_generated_unreviewed'},
            'analysis': {'analysis_id': str(uuid5(NAMESPACE, f'analysis/{key}/{ANALYZER_VERSION}')), 'image_id': image_id,
                         'method': ANALYZER_VERSION, 'predicted_class': predicted, 'features': features, 'provenance': 'calculated',
                         'limitations': 'Image statistics on synthetic imagery; not a trained detector or an engineering diagnosis.'},
            'png_base64': base64.b64encode(data).decode(),
        })
    return {'images': items, 'evaluation': {'images': len(items), 'accuracy': correct / len(items), 'confusion': confusion,
            'note': 'Analyzer thresholds were set on these same 16 synthetic images (no held-out split); this checks consistency, it is not an accuracy claim.'}}
