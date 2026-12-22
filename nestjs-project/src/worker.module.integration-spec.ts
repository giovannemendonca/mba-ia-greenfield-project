import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { WorkerModule } from './worker.module';

/**
 * Boots the worker's root module on its own, as the video-worker container does.
 * Other specs load it next to AppModule, which registers every entity and hides
 * missing relations.
 */
describe('WorkerModule (integration)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('resolves the metadata of Video and its related entities', () => {
    const dataSource = moduleRef.get(DataSource);

    const entities = dataSource.entityMetadatas.map((meta) => meta.name);

    expect(entities).toEqual(
      expect.arrayContaining(['Video', 'User', 'Channel']),
    );
  });
});
