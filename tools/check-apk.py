import json
import zipfile

path = r'D:\ai助手\dist\ghost-assistant-0.3.0-release.apk'
z = zipfile.ZipFile(path)
models = z.read('assets/web/src/core/models.js').decode('utf-8')
print('default yuan:', "DEFAULT_MODEL_ID = 'yuan'" in models)
print('first model:', models.split('export const MODELS = {')[1][:80].replace('\n', ' '))
data = json.loads(z.read('assets/web/live2d/yuan/yuan.model3.json').decode('utf-8'))
refs = data['FileReferences']
print('expressions:', len(refs.get('Expressions', [])), 'motions:', list(refs.get('Motions', {})))
main = z.read('assets/web/src/main.js').decode('utf-8')
print('migration:', 'ghost.modelDefault.v2' in main)
print('entries:', len(z.namelist()))
