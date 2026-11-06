// esbuild 用 loader: 'text' 把 .css 打成字符串模块，这里只是让 TypeScript 认识这种导入。
declare module '*.css' {
  const text: string
  export default text
}
