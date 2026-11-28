"""Check normal MIR and an intentionally broken copy with LLVM 21.1.8.

Usage: LLVM_BIN=/path/to/bin python3 verify_mir.py [input_dir] [output_dir]
Only the MachineVerifier runs; no target code is executed.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys


def main():
    here = Path(__file__).resolve().parent
    source = (Path(sys.argv[1]) if len(sys.argv) > 1 else here / 'observed') / 'isel.mir'
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path('verification')
    bindir = os.environ.get('LLVM_BIN')
    llc = str(Path(bindir) / 'llc') if bindir else shutil.which('llc')
    if not llc:
        raise RuntimeError('Set LLVM_BIN to LLVM 21.1.8/bin')
    version = subprocess.check_output([llc, '--version'], text=True).splitlines()[0]
    if not re.search(r'\b21\.1\.8\b', version):
        raise RuntimeError('This exercise requires LLVM 21.1.8: ' + version)
    original = source.read_bytes()
    lines = original.decode().splitlines(keepends=True)
    definitions = [line for line in lines if ' = M2_maci ' in line]
    if len(definitions) != 1:
        raise RuntimeError('Expected exactly one MAC definition; inspect the input')
    out.mkdir(parents=True, exist_ok=True)
    broken = out / 'missing-def.mir'
    if broken.resolve() == source.resolve():
        raise RuntimeError('Output must not replace the input')
    broken.write_text(''.join(line for line in lines if line != definitions[0]))
    # LLVM deliberately aborts for this invalid fixture. Avoid a core dump.
    if os.name == 'posix':
        import resource
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    options = ['-mtriple=hexagon', '-mcpu=hexagonv60', '-run-pass=none', '-verify-machineinstrs']
    def check(path):
        return subprocess.run([llc, *options, str(path), '-o', os.devnull],
                              capture_output=True, text=True)
    normal = check(source)
    invalid = check(broken)
    diagnostic = 'Reading virtual register without a def'
    if normal.returncode != 0:
        raise RuntimeError('Normal MIR failed verification: ' + normal.stderr)
    if invalid.returncode == 0 or diagnostic not in invalid.stderr:
        raise RuntimeError('Broken MIR did not produce the expected diagnostic: ' + invalid.stderr)
    if source.read_bytes() != original:
        raise RuntimeError('Input changed during verification')
    report = {
        'llvm_version': version, 'target': 'hexagonv60', 'options': options,
        'evidence': 'MachineVerifier only; deliberately invalid fixture; no target execution',
        'input_sha256': hashlib.sha256(original).hexdigest(),
        'broken_sha256': hashlib.sha256(broken.read_bytes()).hexdigest(),
        'removed_instruction': definitions[0].strip(),
        'normal_returncode': normal.returncode,
        'broken_rejected': invalid.returncode != 0,
        'expected_diagnostic': diagnostic,
    }
    (out / 'mir-verification.json').write_text(json.dumps(report, indent=2) + '\n')
    print('PASS: normal MIR accepted; missing-definition fixture rejected')


if __name__ == '__main__':
    main()
