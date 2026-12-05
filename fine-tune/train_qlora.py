#!/usr/bin/env python3
import argparse
import inspect
from pathlib import Path

import torch
from datasets import load_dataset
from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from trl import SFTTrainer

try:
    from trl import SFTConfig
except ImportError:
    SFTConfig = None


SCRIPT_DIR = Path(__file__).resolve().parent
BASE_MODEL = "Qwen/Qwen2.5-Coder-7B-Instruct"
MAX_LENGTH = 1024


def make_sft_config(output_dir: Path, epochs: int, compute_dtype: torch.dtype):
    kwargs = {
        "output_dir": str(output_dir),
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 8,
        "gradient_checkpointing": True,
        "optim": "paged_adamw_8bit",
        "bf16": compute_dtype == torch.bfloat16,
        "fp16": False,
        "num_train_epochs": epochs,
        "learning_rate": 2e-4,
        "logging_steps": 5,
        "save_strategy": "steps",
        "save_steps": 100,
        "dataset_text_field": "text",
        "packing": False,
        "seed": 3407,
    }

    if SFTConfig is not None:
        signature = inspect.signature(SFTConfig.__init__)
        if "max_length" in signature.parameters:
            kwargs["max_length"] = MAX_LENGTH
        elif "max_seq_length" in signature.parameters:
            kwargs["max_seq_length"] = MAX_LENGTH
        return SFTConfig(**kwargs)

    from transformers import TrainingArguments

    training_kwargs = {
        key: value
        for key, value in kwargs.items()
        if key not in {"dataset_text_field", "packing", "max_length", "max_seq_length"}
    }
    training_kwargs["remove_unused_columns"] = False
    return TrainingArguments(**training_kwargs)


def build_trainer(model, tokenizer, dataset, sft_config):
    kwargs = {"model": model, "train_dataset": dataset, "args": sft_config}
    signature = inspect.signature(SFTTrainer.__init__)
    if "processing_class" in signature.parameters:
        kwargs["processing_class"] = tokenizer
    elif "tokenizer" in signature.parameters:
        kwargs["tokenizer"] = tokenizer
    if "dataset_text_field" in signature.parameters:
        kwargs["dataset_text_field"] = "text"
    if "max_seq_length" in signature.parameters:
        kwargs["max_seq_length"] = MAX_LENGTH
    elif "max_length" in signature.parameters:
        kwargs["max_length"] = MAX_LENGTH
    if "packing" in signature.parameters:
        kwargs["packing"] = False
    return SFTTrainer(**kwargs)


def print_next_steps(merged_output: Path):
    print("\nNext steps:")
    print("1. Convert the merged model with llama.cpp:")
    print(
        f"   python llama.cpp/convert_hf_to_gguf.py {merged_output} "
        "--outfile evo-coder-7b-q4_k_m.gguf --outtype q4_k_m"
    )
    print(
        "   .\\llama.cpp\\llama-quantize.exe evo-coder-7b-f16.gguf "
        "evo-coder-7b-q4_k_m.gguf Q4_K_M"
    )
    print("2. Or place evo-coder-7b-q4_k_m.gguf beside fine-tune/Modelfile and run:")
    print("   ollama create evo-coder:7b -f fine-tune/Modelfile")
    print("   ollama create palsulearav934/evo-coder:7b -f fine-tune/Modelfile")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", default=str(SCRIPT_DIR / "evo_dataset.jsonl"))
    parser.add_argument("--output-dir", default=str(SCRIPT_DIR / "outputs"))
    parser.add_argument("--epochs", type=int, default=3)
    args = parser.parse_args()

    if not torch.cuda.is_available():
        print("WARNING: CUDA is not available. Training may be slow or fail on CPU.")

    compute_dtype = (
        torch.bfloat16
        if torch.cuda.is_available() and torch.cuda.is_bf16_supported()
        else torch.float16
    )
    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=compute_dtype,
        bnb_4bit_use_double_quant=True,
        llm_int8_skip_modules=["lm_head"],
    )
    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        quantization_config=bnb_config,
        device_map={"": 0},
        trust_remote_code=True,
        dtype=compute_dtype,
        low_cpu_mem_usage=True,
    )
    model = prepare_model_for_kbit_training(model)
    model.gradient_checkpointing_enable()

    lora_config = LoraConfig(
        r=16,
        lora_alpha=16,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora_config)
    for parameter in model.parameters():
        if parameter.requires_grad:
            parameter.data = parameter.data.to(compute_dtype)

    dataset = load_dataset("json", data_files=args.dataset, split="train")
    dataset = dataset.map(
        lambda row: {
            "text": tokenizer.apply_chat_template(
                row["messages"],
                tools=row.get("tools"),
                tokenize=False,
                add_generation_prompt=False,
            )
        },
        remove_columns=[column for column in dataset.column_names if column != "text"],
    )

    output_dir = Path(args.output_dir).resolve()
    lora_output = output_dir / "lora-adapter"
    merged_output = output_dir / "merged-evo-coder-7b"
    lora_output.parent.mkdir(parents=True, exist_ok=True)

    sft_config = make_sft_config(lora_output, args.epochs, compute_dtype)
    trainer = build_trainer(model, tokenizer, dataset, sft_config)
    trainer.train()

    model.save_pretrained(lora_output)
    tokenizer.save_pretrained(lora_output)
    print(f"LoRA adapter saved to: {lora_output}")

    base_model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL,
        dtype=torch.float16,
        low_cpu_mem_usage=True,
        device_map="cpu",
        trust_remote_code=True,
    )
    merged_model = PeftModel.from_pretrained(base_model, lora_output)
    merged_model = merged_model.merge_and_unload()
    merged_model.save_pretrained(merged_output)
    tokenizer.save_pretrained(merged_output)
    print(f"Merged Hugging Face model saved to: {merged_output}")
    print_next_steps(merged_output)


if __name__ == "__main__":
    main()
