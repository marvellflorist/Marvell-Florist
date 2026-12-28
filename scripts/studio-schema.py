"""Regenerate the Studio controls after changing Decap config (requires PyYAML)."""
import json
from pathlib import Path
import yaml

groups = yaml.safe_load(Path('admin/config.yml').read_text())['collections']
schema = {Path(f['file']).stem: f['fields'] for group in groups for f in group['files']}
Path('marvell-admin/public/assets/studio-fields.json').write_text(
    json.dumps(schema, indent=2, ensure_ascii=False)+'\n')
