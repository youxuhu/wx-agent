#!/usr/bin/env python3
import subprocess,pathlib
root=pathlib.Path(__file__).resolve().parents[1]
for name in ['undo.test.mjs','conversation.mjs','native-session.mjs','footer.mjs','bridge.mjs','pdf.mjs','evidence.mjs','artifacts.mjs','light-runtime.mjs','plan-role.mjs','inner-loop.mjs','inner-loop-integration.mjs','inner-loop-budget.mjs','inner-loop-tui.mjs','inner-loop-auto.mjs','inner-playground.mjs','inner-assistant.mjs','inner-memory.mjs','inner-budget.mjs','inner-compaction.mjs','inner-sandbox.mjs','inner-initiative.mjs','computer-use.mjs']:
 print('RUN',name,flush=True);subprocess.run(['node',str(root/'tests'/name)],check=True,timeout=40)
subprocess.run(['python3',str(root/'tests/pre-push.py')],check=True,timeout=30)
print('All offline runtime checks passed.')
