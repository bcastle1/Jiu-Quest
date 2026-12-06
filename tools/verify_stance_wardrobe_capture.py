"""Authenticate one complete frozen wardrobe pose, including a completed pose from an interrupted batch."""
import hashlib
import json
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verified_key(directory, frame, camera):
    report_file = directory/'report.json'
    report = json.loads(report_file.read_bytes())
    process_file = directory/'process-exit.json'
    process = json.loads(process_file.read_bytes())
    result_file = directory/'job-result.json'
    result = json.loads(result_file.read_bytes()) if result_file.is_file() else {}
    full = report['status']=='complete' and result.get('ok') and process['exitCode']==0 and not process['timedOut']
    if full:
        outputs = {o['file']:o['sha256'] for o in result['outputs']}
        assert len(report['outputs'])==len(outputs)
        assert all(outputs[Path(o['path']).name]==o['sha256'] for o in report['outputs'])
    expected = {row['pass'] for row in report['spec']['passes']}
    rows = [row for row in report['outputs'] if row['frame']==frame and row['camera']==camera]
    if len(rows)!=len(expected) or {o['pass'] for o in rows}!=expected:
        raise ValueError(f'Incomplete native {camera} wardrobe frame {frame}')
    receipts = {}
    for row in rows:
        mrq = (directory/(row['stem']+'-mrq-report.json')).read_bytes()
        capture = json.loads(mrq)
        assert row['sameFrozenGeometry'] and capture['runtimeVerified'] and capture['status']=='single_frame_written'
        assert capture['beforeStateSha256']==capture['afterStateSha256']
        assert capture['output']['sha256']==row['sha256']
        assert capture['outputResolution']==[row['width'],row['height']]
        if not full:
            assert digest((directory/Path(row['path']).name).read_bytes())==row['sha256']
        receipts[row['pass']]=digest(mrq)
    pass_hash=digest(json.dumps(receipts,sort_keys=True,separators=(',',':')).encode())
    if full:
        receipt={'nativeResultSha256':digest(result_file.read_bytes())}
    else:
        # A later frame can crash the editor after this complete, verified pose
        # has been written. Keep that process failure explicit in its receipt.
        provenance={'sourceReport':digest(report_file.read_bytes()),
                    'sourceExit':digest(process_file.read_bytes()),'completePose':pass_hash}
        receipt={'nativeResultSha256':digest(json.dumps(provenance,sort_keys=True).encode()),
                 'interruptedSource':provenance}
    receipt['nativePoseReceiptSha256']=pass_hash
    return report,receipt
