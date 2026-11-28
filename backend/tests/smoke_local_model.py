"""Run with a prepared manifest to test the real model, independent of Gmail."""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from local_gemma import LocalGemma, server_command

MONDAY = ("Students with pending biometric registration must visit the workshop on Monday. "
          "Check attendance after each class and report discrepancies to the TAs immediately. "
          "Check Moodle marks weekly and email the instructor about errors.")


def mail(subject, body, sent_at="2026-11-28T12:00:00+05:30"):
    return {"subject": subject, "body": body, "sent_at": sent_at}


def check(model):
    notice = mail("Registration", MONDAY)
    prompt = model.prompt_ids(**notice, length=2)
    adapter_id, = [row["id"] for row in model.http.get("/lora-adapters").raise_for_status().json()
                   if Path(row["path"]).resolve() == model.adapter and row["scale"] == 1]
    results = []
    for scale in (0, 1):
        response = model.complete(prompt, 1, n_probs=5, cache_prompt=False,
                                  lora=[{"id": adapter_id, "scale": scale}])
        results.append(response.get("completion_probabilities", response.get("probs")))
    if not all(results) or results[0] == results[1]:
        raise AssertionError("No measurable next-token difference between adapter scales 0 and 1.")
    print("Adapter scale changes next-token probabilities.", flush=True)
    for name, message, expected in (
        ("English", mail("APL100 lab report", "Submit the APL100 lab report by 30 November 2026."), "2026-11-30"),
        ("Hindi", mail("कक्षा", "आज की कक्षा रद्द कर दी गई है।"), None),
        ("Unknown timestamp", mail("Form", "Submit the form by next Friday.", None), None),
    ):
        insight = model.summarize(message, 2)
        print(name, insight, flush=True)
        if insight.deadline != expected:
            raise AssertionError(f"{name}: unexpected deadline {insight.deadline}")
        if name == "Hindi" and not any(c.isascii() and c.isalpha() for c in insight.summary):
            raise AssertionError("Hindi summary must be in English.")
    short, detailed = (model.summarize(notice, n).summary for n in (1, 3))
    print("Short:", short, "\nDetailed:", detailed, flush=True)
    if not all(s in short.lower() for s in ("monday", "registration")):
        raise AssertionError("Short missed Monday registration.")
    if not all(s in detailed.lower() for s in ("monday", "attendance", "moodle", "week")):
        raise AssertionError("Detailed missed a task or its timing.")
    if len(detailed) <= len(short):
        raise AssertionError("Detailed did not add detail.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    model = LocalGemma(manifest)
    log_path = args.manifest.with_name("model-smoke.log")
    with log_path.open("w") as log:
        command = [*server_command(manifest), "-lv", "4"]
        proc = subprocess.Popen(command, stdout=log, stderr=log)
        try:
            for _ in range(120):
                if proc.poll() is not None:
                    raise RuntimeError(f"llama-server exited with {proc.returncode}. See {log_path}")
                if model.readiness() == "ready":
                    check(model)
                    return
                time.sleep(1)
            raise RuntimeError(f"Model failed to become ready. See {log_path}")
        finally:
            if proc.poll() is None:
                proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


if __name__ == "__main__":
    main()
