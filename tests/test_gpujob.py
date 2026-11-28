import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('gpujob', Path(__file__).resolve().parent.parent / 'skills' / 'gpu-jobs' / 'scripts' / 'gpujob.py')
gpujob = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gpujob)


class GpujobTest(unittest.TestCase):
    def test_redacts_secret_looking_arguments(self):
        cmd = gpujob.redact(['python', 'train.py', '--api-key=abc', '--token', 'xyz', 'HF_TOKEN=s3cret', '--lr', '3e-4'])
        for secret in ('abc', 'xyz', 's3cret'):
            self.assertNotIn(secret, cmd)
        self.assertIn('--lr 3e-4', cmd)

    def test_guesses_launch_script(self):
        self.assertEqual(gpujob.guess_script(['torchrun', '--nproc_per_node', '2', 'train.py', '--cfg', 'a.yaml']), 'train.py')
        self.assertEqual(gpujob.guess_script(['python', '-m', 'pkg.train']), '-m pkg.train')
        self.assertEqual(gpujob.guess_script(['bash', 'run.sh']), 'run.sh')

    def test_gpu_lists(self):
        self.assertEqual(gpujob.parse_gpus('1,0,1'), [0, 1])
        self.assertIsNone(gpujob.parse_gpus('GPU-abc'))
        self.assertIsNone(gpujob.parse_gpus(''))


if __name__ == '__main__':
    unittest.main()
