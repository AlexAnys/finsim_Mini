"""Behavior fixtures for clean release deployment (no network/DB)."""
import importlib.util
import io
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]

def load(name, path):
    spec=importlib.util.spec_from_file_location(name, ROOT/path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module

release=load('prepare_release','scripts/ops/prepare-release.py')
env=load('sync_env','scripts/ops/sync-env.py')
cron=load('pilot_cron','scripts/ops/cron.py')

class ReleaseTests(unittest.TestCase):
    def setUp(self):self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()
    def tar(self,name,files):
        path=self.root/name
        with tarfile.open(path,'w:gz') as out:
            for name,content in files.items():
                member=tarfile.TarInfo(name);member.size=len(content);out.addfile(member,io.BytesIO(content))
        return path
    def test_deleted_source_does_not_survive_next_release(self):
        first=release.prepare(self.root,self.tar('one.tgz',{'app.ts':b'old','obsolete.ts':b'delete me'}),'a'*40)
        second=release.prepare(self.root,self.tar('two.tgz',{'app.ts':b'new'}),'b'*40)
        self.assertTrue((first/'obsolete.ts').exists());self.assertFalse((second/'obsolete.ts').exists())
        self.assertEqual((second/'app.ts').read_text(),'new')
    def test_archive_rejects_path_escape_and_different_same_sha(self):
        with self.assertRaisesRegex(ValueError,'unsafe'):release.prepare(self.root,self.tar('bad.tgz',{'../escape':b'x'}),'a'*40)
        release.prepare(self.root,self.tar('one.tgz',{'app.ts':b'1'}),'a'*40)
        with self.assertRaisesRegex(ValueError,'differs'):release.prepare(self.root,self.tar('two.tgz',{'app.ts':b'2'}),'a'*40)
    def test_env_drops_retired_model_choices_and_keeps_everything_else(self):
        source=self.root/'old.env';target=self.root/'new.env'
        kept=['AUTH_SECRET=existing','MIMO_API_KEY=media-existing','OCR_PROVIDER=qwen','QWEN_OCR_MODEL=qwen-vl-ocr','MIMO_STT_MODEL=asr','AI_RATE_LIMIT_ENABLED=true','DEEPSEEK_BASE_URL=https://api.deepseek.com/v1']
        source.write_text('\n'.join(kept+["AI_PROVIDER='deepseek'",'AI_FALLBACK_PROVIDER=deepseek',"AI_EVALUATION_MODEL='deepseek-v4-pro'",'AI_SUBJECTIVE_GRADE_FALLBACK_MODEL=deepseek-flash','DEEPSEEK_MODEL=','MIMO_MODEL=mimo-v2.5-pro'])+'\n')
        with patch.dict(os.environ,{'CRON_TOKEN':'token$literal','AI_EVALUATION_MODEL':'deepseek-v4-pro','MIMO_API_KEY':'must-not-replace-media'},clear=True):
            env.sync(source,target,self.root,'a'*40,'staging')
        lines=target.read_text().splitlines()
        self.assertEqual(lines[:len(kept)],kept)
        self.assertEqual(lines[len(kept):-1],["CRON_TOKEN='token$literal'","APP_GIT_SHA='"+'a'*40+"'","APP_ENV='staging'"])
        self.assertEqual(target.stat().st_mode & 0o777,0o600)
    def test_cron_distinguishes_business_failure_from_http_success(self):
        self.assertFalse(cron.business_ok({'success':True,'data':{'failed':1,'markedFailed':2}}))
        self.assertFalse(cron.business_ok({'success':True,'data':{'results':[{'ok':False}]}}))
        self.assertTrue(cron.business_ok({'success':True,'data':{'failed':0,'results':[{'ok':True,'skipped':True}]}}))
    def test_missing_cron_token_fails_before_runtime_mutation(self):
        source=self.root/'old.env';target=self.root/'new.env';source.write_text('AUTH_SECRET=existing\nCRON_TOKEN=""\n')
        with patch.dict(os.environ,{},clear=True):
            with self.assertRaisesRegex(ValueError,'CRON_TOKEN'):env.sync(source,target,self.root,'a'*40,'staging')
        self.assertFalse(target.exists());self.assertEqual(source.read_text(),'AUTH_SECRET=existing\nCRON_TOKEN=""\n')

if __name__=='__main__':unittest.main()
