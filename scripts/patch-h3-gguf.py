"""Preserve native H3 text+vision weights bundled in a ComfyUI-format GGUF."""
import argparse
import hashlib
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('home', type=Path)
home = parser.parse_args().home.resolve()
loader = home/'custom_nodes'/'ComfyUI-GGUF'/'loader.py'
records = home/'h3-install'
records.mkdir(exist_ok=True)
backup = records/'gguf-loader.leejet-original.py'
manifest = records/'gguf-compatibility-fix.json'
current = loader.read_bytes()
if backup.exists():
    original = backup.read_bytes()
    previous = json.loads(manifest.read_text()) if manifest.exists() else {}
    if current != original and hashlib.sha256(current).hexdigest() != previous.get('patchedSha256'):
        raise SystemExit('Loader has other changes; inspect before applying this fix.')
else:
    original = current
    backup.write_bytes(original)
text = original.decode('utf-8').replace('\r\n', '\n')
before = '    arch = extra.get("arch_str", None)\n'
after = before + '''    # Native H3 GGUFs already contain ComfyUI text and visual state keys.
    # Preserve the bundled vision tower instead of requiring/replacing it via mmproj.
    if (arch == "qwen3vl" and "visual.deepstack_merger_list.0.norm.weight" in sd
            and "model.layers.49.self_attn.q_proj.weight" in sd
            and "model.layers.50.self_attn.q_proj.weight" not in sd):
        return sd
'''
if text.count(before) != 1:
    raise SystemExit('Loader version changed; inspect compatibility before applying this fix.')
loader.write_text(text.replace(before, after), encoding='utf-8')
manifest.write_text(json.dumps({
    'file': str(loader), 'originalSha256': hashlib.sha256(original).hexdigest(),
    'patchedSha256': hashlib.sha256(loader.read_bytes()).hexdigest(),
    'reason': 'Preserve native 50-layer H3 Qwen3-VL-32B text and embedded visual state; no external mmproj is needed for this combined GGUF.',
    'backup': str(backup),
}, indent=2), encoding='utf-8')
print('Native H3 GGUF compatibility fix applied; original and hashes saved in h3-install')
