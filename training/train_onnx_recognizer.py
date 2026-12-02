#!/usr/bin/env python3
"""
Experimental compact CRNN-CTC recognizer trainer for offline line recognition.
Trains on CPU or CUDA GPU from manifest.jsonl (`image`, `gt`) and saves a PyTorch
checkpoint + character vocabulary for INT8 ONNX export.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
from PIL import Image

try:
    import torch
    import torch.nn as nn
    from torch.utils.data import DataLoader, Dataset
except ImportError as exc:  # pragma: no cover
    raise SystemExit("PyTorch is required. Run: pip install torch") from exc


class LineDataset(Dataset):
    def __init__(self, records: List[dict], char_to_idx: Dict[str, int], img_height: int = 48, max_width: int = 512):
        self.records = records
        self.char_to_idx = char_to_idx
        self.img_height = img_height
        self.max_width = max_width

    def __len__(self) -> int:
        return len(self.records)

    def __getitem__(self, idx: int) -> Tuple[torch.Tensor, torch.Tensor]:
        rec = self.records[idx]
        img = Image.open(rec["image"]).convert("L")
        w, h = img.size
        new_w = max(16, min(self.max_width, int(w * (self.img_height / max(1, h)))))
        img = img.resize((new_w, self.img_height), Image.Resampling.BILINEAR)

        canvas = np.full((self.img_height, self.max_width), 255, dtype=np.float32)
        canvas[:, :new_w] = np.array(img, dtype=np.float32)
        tensor = torch.from_numpy((255.0 - canvas) / 255.0).unsqueeze(0)  # (1, H, W)

        target_ids = [self.char_to_idx[c] for c in rec["gt"] if c in self.char_to_idx]
        return tensor, torch.tensor(target_ids, dtype=torch.long)


def collate_ctc(batch: List[Tuple[torch.Tensor, torch.Tensor]]):
    imgs, targets = zip(*batch)
    img_batch = torch.stack(imgs, dim=0)
    target_lengths = torch.tensor([len(t) for t in targets], dtype=torch.long)
    flat_targets = torch.cat(targets, dim=0) if sum(target_lengths) > 0 else torch.empty(0, dtype=torch.long)
    return img_batch, flat_targets, target_lengths


class CompactCRNN(nn.Module):
    def __init__(self, num_classes: int):
        super().__init__()
        self.cnn = nn.Sequential(
            nn.Conv2d(1, 32, kernel_size=3, padding=1),
            nn.BatchNorm2d(32),
            nn.ReLU(inplace=True),
            nn.MaxPool2d((2, 2)),
            nn.Conv2d(32, 64, kernel_size=3, padding=1),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.MaxPool2d((2, 2)),
            nn.Conv2d(64, 128, kernel_size=3, padding=1),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
            nn.MaxPool2d((2, 1)),
            nn.Conv2d(128, 128, kernel_size=(6, 1)),
            nn.ReLU(inplace=True),
        )
        self.rnn = nn.LSTM(128, 128, num_layers=2, bidirectional=True, batch_first=True)
        self.head = nn.Linear(256, num_classes)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        feat = self.cnn(x)  # (B, C, 1, T)
        feat = feat.squeeze(2).permute(0, 2, 1)  # (B, T, C)
        seq, _ = self.rnn(feat)
        logits = self.head(seq)  # (B, T, num_classes)
        return logits.log_softmax(dim=-1)


def main() -> None:
    parser = argparse.ArgumentParser(description="Train compact CRNN-CTC recognizer for offline ONNX export")
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--out", type=Path, default=Path("training/output/crnn_checkpoint.pt"))
    args = parser.parse_args()

    records = [
        json.loads(line)
        for line in args.manifest.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    if not records:
        raise SystemExit("Manifest is empty.")

    chars = sorted({ch for rec in records for ch in rec["gt"]})
    # index 0 reserved for CTC blank
    vocab = ["<blank>"] + chars
    char_to_idx = {ch: idx for idx, ch in enumerate(vocab) if idx > 0}

    dataset = LineDataset(records, char_to_idx)
    loader = DataLoader(dataset, batch_size=args.batch_size, shuffle=True, collate_fn=collate_ctc)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = CompactCRNN(num_classes=len(vocab)).to(device)
    criterion = nn.CTCLoss(blank=0, zero_infinity=True)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr)

    for epoch in range(1, args.epochs + 1):
        model.train()
        total_loss = 0.0
        steps = 0
        for imgs, targets, target_lengths in loader:
            if targets.numel() == 0:
                continue
            imgs = imgs.to(device)
            targets = targets.to(device)
            target_lengths = target_lengths.to(device)

            log_probs = model(imgs)  # (B, T, C)
            batch_size, time_steps, _ = log_probs.shape
            input_lengths = torch.full((batch_size,), time_steps, dtype=torch.long, device=device)

            loss = criterion(log_probs.permute(1, 0, 2), targets, input_lengths, target_lengths)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()

            total_loss += float(loss.item())
            steps += 1

        avg = total_loss / max(1, steps)
        print(f"Epoch {epoch}/{args.epochs} - CTC loss: {avg:.4f}")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    torch.save({"state_dict": model.state_dict(), "vocab": vocab}, str(args.out))
    print(f"Saved CRNN checkpoint to {args.out} (vocab={len(vocab)} tokens)")


if __name__ == "__main__":
    main()
