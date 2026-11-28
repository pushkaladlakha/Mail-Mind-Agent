#!/usr/bin/env python3
"""Verify and convert the Kaggle adapter without downloading a CUDA checkpoint."""

import argparse
import hashlib
import json
import os
import platform
import re
import secrets
import shutil
import struct
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

TAG = "b12774"
HUB = "https://huggingface.co"
BASE = "gemma-3-4b-pt.Q4_K_M.gguf"
DOWNLOADS = {
    BASE: (f"{HUB}/mradermacher/gemma-3-4b-pt-GGUF/resolve/e0806fb/{BASE}",
           "a8d4343145ebd068ebebc31ddd46ff7da92a073ee3e08e69631dacf2183a470f"),
    "config.json": (f"{HUB}/unsloth/gemma-3-4b-pt-unsloth-bnb-4bit/resolve/c1447b29557a9237103054ae5eef3e50932958b6/config.json",
                    "d9f64855cd7acee0297c952006a46f79d890b05f0eb2103d6670284b3fd3dbc8"),
    "llama-bin.tar.gz": (f"https://github.com/ggml-org/llama.cpp/releases/download/{TAG}/llama-{TAG}-bin-macos-arm64.tar.gz",
                         "70311c4751ed3221e63f47769327dd088d7400f76dcfb81c66ec843db165814d"),
    "llama-src.tar.gz": (f"https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/{TAG}",
                         "615a08fa4154fbc8febdb470b33d8aa48111bc8651aba95f457e7e6cc32f7aaf"),
}
BASE_NAME = "unsloth/gemma-3-4b-pt-unsloth-bnb-4bit"
MAPPING = {"q_proj": "attn_q", "k_proj": "attn_k", "v_proj": "attn_v", "o_proj": "attn_output",
           "gate_proj": "ffn_gate", "up_proj": "ffn_up", "down_proj": "ffn_down"}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def download(root, name):
    url, sha = DOWNLOADS[name]
    path = root / name
    if path.exists() and digest(path) == sha:
        return path
    partial = path.with_suffix(".download")
    print(f"Downloading {name}", flush=True)
    subprocess.run(["/usr/bin/curl", "-fL", "--retry", "2", url, "-o", partial], check=True)
    if digest(partial) != sha:
        raise RuntimeError(f"Checksum mismatch for {name}")
    partial.replace(path)
    return path


def expected_shapes(path, config):
    t = config["text_config"]
    h, m = t["hidden_size"], t["intermediate_size"]
    heads = t["num_attention_heads"] * t["head_dim"]
    kv = t["num_key_value_heads"] * t["head_dim"]
    dims = {"q_proj": (h, heads), "k_proj": (h, kv), "v_proj": (h, kv), "o_proj": (heads, h),
            "gate_proj": (h, m), "up_proj": (h, m), "down_proj": (m, h)}
    with path.open("rb") as file:
        size, = struct.unpack("<Q", file.read(8))
        if size > 2_000_000:
            raise ValueError("Invalid adapter tensor header.")
        tensors = json.loads(file.read(size))
    expected = {}
    for name, meta in tensors.items():
        if name == "__metadata__":
            continue
        matched = re.fullmatch(r"base_model\.model\.model\.language_model\.layers\.(\d+)\."
                               r"(?:self_attn|mlp)\.(\w+)\.lora_([AB])\.weight", name)
        if not matched:
            raise ValueError(f"Unexpected adapter tensor: {name}")
        layer, projection, side = matched.groups()
        src, out = dims[projection]
        shape = [16, src] if side == "A" else [out, 16]
        if meta["shape"] != shape or int(layer) >= t["num_hidden_layers"]:
            raise ValueError(f"Incompatible adapter dimensions: {name}")
        expected[f"blk.{layer}.{MAPPING[projection]}.weight.lora_{side.lower()}"] = shape[::-1]
    if len(expected) != t["num_hidden_layers"] * len(dims) * 2:
        raise ValueError("Incomplete adapter projection pairs.")
    return expected


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Model setup requires Apple Silicon macOS.")
    archive = args.archive.expanduser().resolve(strict=True)
    data = args.data_dir.expanduser().resolve()
    root = data / "models"
    root.mkdir(parents=True, exist_ok=True)
    unpacked = root / "kaggle"
    with zipfile.ZipFile(archive) as pack:
        for name in ("run.json", "adapter/adapter_config.json", "adapter/adapter_model.safetensors",
                     "adapter/tokenizer.json", "adapter/tokenizer_config.json", "adapter/tokenizer.model"):
            pack.extract(name, unpacked)
    adapter_dir = unpacked / "adapter"
    run = json.loads((unpacked / "run.json").read_text())
    config = json.loads((adapter_dir / "adapter_config.json").read_text())
    if config["base_model_name_or_path"] != BASE_NAME or run["base"] != BASE_NAME:
        raise ValueError("The archive was trained against an unexpected base model.")
    if (config["r"], config["lora_alpha"], config["peft_type"], run["max_length"]) != (16, 16, "LORA", 2048):
        raise ValueError("The archive has incompatible adapter settings.")

    base = download(root, BASE)
    metadata = root / "pt-config"
    metadata.mkdir(exist_ok=True)
    for name in ("tokenizer.json", "tokenizer_config.json", "tokenizer.model"):
        shutil.copyfile(adapter_dir / name, metadata / name)
    pt_config = download(root, "config.json")
    base_config = json.loads(pt_config.read_text())
    base_config.pop("quantization_config", None)
    (metadata / "config.json").write_text(json.dumps(base_config), encoding="utf-8")
    shapes = expected_shapes(adapter_dir / "adapter_model.safetensors", base_config)
    for name in ("llama-bin.tar.gz", "llama-src.tar.gz"):
        with tarfile.open(download(root, name)) as tar:
            tar.extractall(root, filter="data")
    llama = root / f"llama-{TAG}" / "llama-server"
    source = root / f"llama.cpp-{TAG}"
    output = root / "mailmind-lora-f16.gguf"
    scratch = output.with_suffix(".part.gguf")
    subprocess.run([sys.executable, source / "convert_lora_to_gguf.py", "--base", metadata,
                    "--outtype", "f16", "--outfile", scratch, adapter_dir],
                   check=True, env={**os.environ, "HF_HUB_OFFLINE": "1"})
    sys.path.insert(0, str(source / "gguf-py"))
    from gguf import GGUFReader
    adapter_gguf = GGUFReader(scratch)
    tensors = {tensor.name: list(tensor.shape) for tensor in adapter_gguf.tensors}
    if tensors != shapes:
        raise ValueError("Converted LoRA tensor names or shapes do not match the expected pairs.")
    reference = GGUFReader(base)
    from tokenizers import Tokenizer
    vocabulary = reference.fields["tokenizer.ggml.tokens"]
    tok = Tokenizer.from_file(str(adapter_dir / "tokenizer.json"))
    for token, index in tok.get_vocab().items():
        if token == "<image_soft_token>" and index == len(vocabulary.data):
            continue
        if index >= len(vocabulary.data):
            raise ValueError(f"Token {index} absent from the GGUF base vocabulary.")
        actual = vocabulary.parts[vocabulary.data[index]].tobytes().decode()
        if actual != token and (set(token) != {"▁"} or actual != " " * len(token)):
            raise ValueError(f"Tokenizer vocabulary mismatch at token {index}.")
    base_tensors = {tensor.name: list(tensor.shape) for tensor in reference.tensors}
    for name, shape in shapes.items():
        original = base_tensors[name.rsplit(".lora_", 1)[0]]
        if (name.endswith("_a") and original[0] != shape[0]) or (name.endswith("_b") and original[1] != shape[1]):
            raise ValueError(f"Base weights mismatch for {name}")
    scratch.replace(output)
    instruction = run["prompt_instruction"]
    model_key = secrets.token_urlsafe(32)
    key_file = data / "model.key"
    key_file.write_text(model_key + "\n")
    manifest = {
        "llama_server": str(llama), "base": str(base), "adapter": str(output),
        "tokenizer": str(adapter_dir / "tokenizer.json"), "instruction": instruction,
        "model_key": model_key, "model_key_file": str(key_file), "archive_sha256": digest(archive),
        "base_sha256": DOWNLOADS[BASE][1], "adapter_sha256": digest(output), "runtime": TAG,
    }
    manifest["fingerprint"] = hashlib.sha256(json.dumps({
        k: manifest[k] for k in ("base_sha256", "adapter_sha256", "runtime", "instruction")
    }, sort_keys=True).encode()).hexdigest()
    temporary = data / "model.json.tmp"
    temporary.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    temporary.replace(data / "model.json")
    print(f"Prepared {len(tensors)} adapter tensors and matching PT base.", flush=True)


if __name__ == "__main__":
    main()
