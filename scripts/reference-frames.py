"""Render Python reference frames for the sample dive."""
import os
import sys
from pathlib import Path

reference, output = (Path(arg).resolve() for arg in sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
sample_path = Path(__file__).resolve().parents[1] / "src" / "sample-dive.ssrf"
sys.path.insert(0, str(reference / "src"))
os.chdir(reference)

from PIL import Image
from overlay import _compile_template, _render_dynamic_frame
from parser import parse_dive_log
from profile_graph import compile_profile_template, render_profile_frame
from template import load_template

samples = parse_dive_log(str(sample_path)).samples
for name in ("shearwater-perdix-ai-oc-tech", "shearwater-perdix-ai-cc-tech", "profile-simple", "profile-full"):
    template = load_template(f"templates/{name}.yaml")
    size = template["width"], template["height"]
    profile = name.startswith("profile")
    compiled = (compile_profile_template(template, samples, size, samples[-1].time + 1)
                if profile else _compile_template(template, size))
    for time in (60, 587, 2400, 4000):
        sample = next(s for s in reversed(samples) if s.time <= time)
        frame = render_profile_frame(compiled, time) if profile else _render_dynamic_frame(sample, compiled)
        Image.fromarray(frame).save(output / f"{name}-{time}.png")
