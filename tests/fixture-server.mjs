import { createServer } from '../server.mjs';
import { fixtureService } from './provider-fixture.mjs';
createServer({ service: fixtureService(), map: null }).listen(4174, '127.0.0.1', () => console.log('仅供测试的接口替身服务 http://127.0.0.1:4174（不是高德实时数据）'));
