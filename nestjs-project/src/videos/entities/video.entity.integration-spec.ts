import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { Channel } from '../../channels/entities/channel.entity';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let videoRepository: Repository<Video>;
  let userCounter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createUser(): Promise<User> {
    return userRepository.save(
      userRepository.create({
        email: `video_entity_${++userCounter}@example.com`,
        password: 'hash',
        is_confirmed: true,
      }),
    );
  }

  it('defaults to draft with the Portuguese placeholder title', async () => {
    const user = await createUser();

    const saved = await videoRepository.save(
      videoRepository.create({ user_id: user.id, public_id: 'defaults001' }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.title).toBe('Sem título');
    expect(found.size_bytes).toBeNull();
  });

  it('enforces a unique public id', async () => {
    const user = await createUser();
    await videoRepository.save(
      videoRepository.create({ user_id: user.id, public_id: 'duplicate01' }),
    );

    await expect(
      videoRepository.save(
        videoRepository.create({ user_id: user.id, public_id: 'duplicate01' }),
      ),
    ).rejects.toThrow(/duplicate key value|UNIQUE/i);
  });

  it('returns size and duration as numbers, not strings', async () => {
    const user = await createUser();
    const saved = await videoRepository.save(
      videoRepository.create({
        user_id: user.id,
        public_id: 'numbers0001',
        size_bytes: 10 * 1024 * 1024 * 1024,
        duration_seconds: 12.345,
      }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.size_bytes).toBe(10 * 1024 * 1024 * 1024);
    expect(found.duration_seconds).toBe(12.345);
  });

  it('removes videos when their owner is deleted', async () => {
    const user = await createUser();
    const saved = await videoRepository.save(
      videoRepository.create({ user_id: user.id, public_id: 'cascade0001' }),
    );

    await userRepository.delete({ id: user.id });

    expect(await videoRepository.findOneBy({ id: saved.id })).toBeNull();
  });
});
