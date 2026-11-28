"""Reproduce the LLVM 21.1.8 / Hexagon v60 compilation lab.

Set LLVM_BIN to the bin directory of an LLVM 21.1.8 installation that includes
Hexagon. No SDK, target runtime, API key, or third-party Python module is needed.
Only compilation and assembly are performed; this is not a target execution test.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent


def main():
    bindir = os.environ.get('LLVM_BIN', '')

    def tool(name):
        value = str(Path(bindir) / name) if bindir else shutil.which(name)
        if not value or not Path(value).is_file():
            raise RuntimeError('Set LLVM_BIN to LLVM 21.1.8/bin: missing ' + name)
        return value

    clang, llc, assembler = map(tool, ('clang', 'llc', 'llvm-mc'))
    for binary in (clang, llc, assembler):
        version = subprocess.check_output([binary, '--version'], text=True)
        if not re.search(r'\b21\.1\.8\b', version):
            raise RuntimeError('This snapshot requires LLVM 21.1.8: ' + version.splitlines()[0])
    out = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE / 'observed'
    out.mkdir(parents=True, exist_ok=True)

    def call(binary, *args):
        subprocess.run([binary, *args], cwd=out, check=True, capture_output=True, text=True)

    shutil.copyfile(HERE / 'axpy.c', out / 'axpy.c')
    call(clang, '--target=hexagon', '-mcpu=hexagonv60', '-O2', '-ffreestanding',
         '-fno-vectorize', '-fno-slp-vectorize', '-fno-unroll-loops', '-S',
         '-emit-llvm', 'axpy.c', '-o', 'axpy.ll')
    common = ('-O2', '-mcpu=hexagonv60')
    for name, options in (
        ('isel', ('-stop-after=finalize-isel',)),
        ('scheduled', ('-stop-before=greedy',)),
        ('allocated', ('-stop-after=virtregrewriter',)),
        ('stress-allocated', ('-stress-regalloc=4', '-stop-after=virtregrewriter')),
    ):
        call(llc, *common, *options, 'axpy.ll', '-o', name + '.mir')
    report = {'llvm_version': '21.1.8', 'target': 'hexagonv60',
              'evidence': 'compiler output and successful assembly; no target execution',
              'variants': {}}
    for name, options in (('normal', ()), ('stress', ('-stress-regalloc=4',))):
        call(llc, *common, *options, '-pass-remarks-filter=pipeliner|regalloc|prologepilog',
             '-pass-remarks-output=' + name + '.yaml', 'axpy.ll', '-o', name + '.s')
        # Prove that the emitted packets also pass the target assembler. Objects
        # stay temporary; the public corpus contains only text, never binaries.
        with tempfile.TemporaryDirectory() as temporary:
            call(assembler, '-triple=hexagon', '-mcpu=hexagonv60', '-filetype=obj',
                 name + '.s', '-o', str(Path(temporary) / 'axpy.o'))
        asm = (out / (name + '.s')).read_text()
        remarks = (out / (name + '.yaml')).read_text()
        start = re.search(r'^\.LBB\d+_2:', asm, re.M).end()
        end = re.search(r'^\.LBB\d+_3:', asm[start:], re.M).start() + start
        kernel = asm[start:end]
        packet_count = len(re.findall(r'^\s*\{\s*$', kernel, re.M))
        # For n >= 1, inspect the branch guards and loop count in the .s file:
        # the preloaded iteration is handled separately, so the kernel runs n-1
        # times. These are static issued-packet counts, not measured cycles.
        pre = len(re.findall(r'^\s*\{\s*$', asm[:start], re.M))
        post = len(re.findall(r'^\s*\{\s*$', asm[end:], re.M))
        stack = int(re.search(r'NumStackBytes:\s*[\x27\x22]?(\d+)', remarks).group(1))
        ii = int(re.search(r'\bII:\s*[\x27\x22]?(\d+)', remarks).group(1))
        stage = int(re.search(r'MaxStageCount:\s*[\x27\x22]?(\d+)', remarks).group(1))
        report['variants'][name] = {'pipeliner_ii': ii, 'max_stage_index': stage,
                                     'final_kernel_packets': packet_count,
                                     'stack_frame_bytes': stack,
                                     'preparation_packets_n_ge_1': pre,
                                     'final_packets_n_ge_1': post,
                                     'issued_packets_n1': pre + post,
                                     'issued_packets_n8': pre + 7 * packet_count + post}
    expected = {'normal': (2, 1, 2, 0, 3, 1, 4, 18),
                'stress': (2, 1, 4, 16, 4, 3, 7, 35)}
    for name, numbers in expected.items():
        actual = tuple(report['variants'][name].values())
        if actual != numbers:
            raise RuntimeError('Snapshot differs; inspect before updating the lesson: ' + str(report))
    report['sha256'] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                        for p in sorted(out.iterdir())
                        if p.is_file() and p.suffix in ('.c', '.ll', '.mir', '.s', '.yaml')}
    (out / 'report.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report['variants'], indent=2))


if __name__ == '__main__':
    main()
