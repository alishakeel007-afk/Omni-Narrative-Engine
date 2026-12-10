import base64, hashlib, io, os, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from fastapi.testclient import TestClient
from workers.video import ingredients_service as service
from workers.video.ingredients_contract import NATIVE_PROFILE

class Volume:
    def reload(self): pass
class Call: object_id='call-1'
class Generator:
    class generate:
        @staticmethod
        def spawn(*args): return Call()
class ServiceTest(unittest.TestCase):
    def test_auth_submit_replay_and_result(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ,{'STUDIO_LTX_TOKEN':'test'}), patch.object(service,'MODEL_FILES',[]), patch.object(service,'ADAPTER_SIZE_BYTES',4), patch.object(service,'_verify_adapter'):
            path=Path(temp)/'adapter';path.write_bytes(b'test');jobs={}; app=service.create_ingredients_api(jobs,Volume(),Volume(),Generator,model_dir=temp,artifact_dir=temp,adapter_path=str(path),adapter_sha256='a'*64)
            client=TestClient(app); self.assertEqual(client.get('/health').status_code,401)
            auth={'Authorization':'Bearer test'}; self.assertEqual(client.get('/health',headers=auth).json()['generation_workflow'],'ingredients-reference')
            image=io.BytesIO();Image.new('RGB',(768,448),'black').save(image,format='PNG');raw=image.getvalue()
            body={'request_id':'00000000-0000-4000-8000-000000000001','reference_base64':base64.b64encode(raw).decode(),'reference_sha256':hashlib.sha256(raw).hexdigest(),'reference_description':'a face','cinematic_action':'a person walks','seed':1}
            first=client.post('/jobs',json=body,headers=auth);self.assertEqual(first.status_code,202); job=first.json()['id']
            self.assertEqual(client.post('/jobs',json=body,headers=auth).json()['id'],job)
            self.assertEqual(client.post('/jobs',json={**body,'seed':2},headers=auth).status_code,409)
            self.assertEqual(client.post('/jobs',json={**body,'image_base64':'not allowed'},headers=auth).status_code,422)
            jobs[job]={'id':job,'status':'complete'}; (Path(temp)/(job+'.mp4')).write_bytes(b'video')
            self.assertEqual(client.get('/jobs/'+job,headers=auth).json()['status'],'complete')
            self.assertEqual(client.get('/jobs/'+job+'/file',headers=auth).content,b'video')
            self.assertEqual(client.get('/health',headers=auth).json()['reference_width'],768)
    def test_native_health_and_submission_keep_reference_sheet_dimensions_separate(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ,{'STUDIO_LTX_TOKEN':'test'}), patch.object(service,'MODEL_FILES',[]), patch.object(service,'ADAPTER_SIZE_BYTES',4), patch.object(service,'_verify_adapter'):
            path=Path(temp)/'adapter';path.write_bytes(b'test');jobs={}; app=service.create_ingredients_api(jobs,Volume(),Volume(),Generator,model_dir=temp,artifact_dir=temp,adapter_path=str(path),adapter_sha256='a'*64,deployment_profile=NATIVE_PROFILE)
            client=TestClient(app); auth={'Authorization':'Bearer test'}
            health=client.get('/health',headers=auth).json()
            self.assertEqual((health['width'],health['height']),(1280,704))
            self.assertEqual((health['reference_width'],health['reference_height']),(768,448))
            self.assertEqual(health['generation_config']['profile'],NATIVE_PROFILE)
            self.assertEqual(len(health['generation_config']['stages']),1)
            self.assertTrue(health['generation_config']['stages'][0]['apply_ic_lora'])
            image=io.BytesIO();Image.new('RGB',(768,448),'black').save(image,format='PNG');raw=image.getvalue()
            body={'request_id':'00000000-0000-4000-8000-000000000002','reference_base64':base64.b64encode(raw).decode(),'reference_sha256':hashlib.sha256(raw).hexdigest(),'reference_description':'a face','cinematic_action':'a person walks','seed':1,'profile':NATIVE_PROFILE,'width':1280,'height':704}
            response=client.post('/jobs',json=body,headers=auth)
            self.assertEqual(response.status_code,202)
            job=jobs[response.json()['id']]
            self.assertEqual(job['generation_config']['output_width'],1280)
            self.assertEqual(client.post('/jobs',json={**body,'width':768,'height':448},headers=auth).status_code,422)
if __name__=='__main__':unittest.main()
