import { join, relative } from 'path';
import { findTsSourceFiles } from '../utils/file-walk';

/** 测试夹具用的源码文件清单，返回项目相对路径。 */
export function collectSourceFiles(
  projectPath: string,
  roots: string[],
  options: { includeTsx?: boolean } = {},
): string[] {
  return roots.flatMap(root =>
    findTsSourceFiles(join(projectPath, root), {
      skipIndex: true,
      includeTsx: options.includeTsx,
    }).map(file => relative(projectPath, file)),
  );
}
