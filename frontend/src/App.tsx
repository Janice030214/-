import React, { useState } from 'react';
import axios from 'axios';

function App() {
  const [productCount, setProductCount] = useState<number>(1);
  const [files, setFiles] = useState<File[]>([]);
  const [prompt, setPrompt] = useState<string>('');
  
  const [isRemovingBg, setIsRemovingBg] = useState<boolean>(false);
  const [mattedImages, setMattedImages] = useState<string[]>([]);
  
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [resultImage, setResultImage] = useState<string | null>(null);

  // 错误提示状态
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCountChange = (count: number) => {
    setProductCount(count);
    setFiles([]);
    setMattedImages([]);
    setResultImage(null);
    setErrorMsg(null);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setMattedImages([]); // 新传图片后清空旧的抠图结果
    if (e.target.files) {
      const selectedFiles = Array.from(e.target.files).slice(0, productCount);
      setFiles(selectedFiles);
    }
  };

  // ----- 新增：处理抠图逻辑 -----
  const handleRemoveBg = async () => {
    if (files.length === 0) {
      setErrorMsg('请先上传图片再进行抠图');
      return;
    }
    
    setIsRemovingBg(true);
    setErrorMsg(null);
    setMattedImages([]);

    const formData = new FormData();
    files.forEach((file) => formData.append('images', file));

    try {
      const response = await axios.post('/api/remove-bg', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (response.data.success) {
        setMattedImages(response.data.mattedImages);
      } else {
         setErrorMsg(response.data.error || '抠图失败');
      }
    } catch (error: any) {
      const errorDetail = error.response?.data?.error || error.message;
      setErrorMsg(`AI 抠图失败: ${errorDetail}`);
    } finally {
      setIsRemovingBg(false);
    }
  };

  // ----- 辅助函数：将 Base64 转回 File 对象 (以便传给原来的生成接口) -----
  const base64ToFile = async (base64Str: string, fileName: string): Promise<File> => {
    const res = await fetch(base64Str);
    const blob = await res.blob();
    return new File([blob], fileName, { type: 'image/png' });
  };

  // ----- 原有的生成海报逻辑 -----
  const handleGenerate = async () => {
    if (files.length === 0 || files.length > productCount) {
      setErrorMsg('请上传正确数量的商品图片');
      return;
    }
    setIsGenerating(true);
    setErrorMsg(null);

    const formData = new FormData();
    
    // 如果用户已经执行了抠图，优先使用抠好的透明底图
    if (mattedImages.length > 0) {
      for (let i = 0; i < mattedImages.length; i++) {
        const mattedFile = await base64ToFile(mattedImages[i], `matted_product_${i}.png`);
        formData.append('images', mattedFile);
      }
    } else {
      // 否则直接使用用户上传的原图
      files.forEach((file) => formData.append('images', file));
    }
    
    formData.append('prompt', prompt);

    try {
      const response = await axios.post('/api/generate', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setResultImage(response.data.imageUrl);
    } catch (error: any) {
      // 捕获后端的具体错误信息
      const errorDetail = error.response?.data?.error || error.message;
      setErrorMsg(`AI 生图失败: ${errorDetail}`);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-900 text-white font-sans">
      {/* Hero Section */}
      <header className="py-12 text-center relative overflow-hidden">
        <div className="absolute inset-0 bg-blue-600/20 blur-[100px] rounded-full z-0"></div>
        <div className="relative z-10 max-w-4xl mx-auto px-4">
          <h1 className="text-5xl font-bold mb-4 bg-gradient-to-r from-blue-400 to-teal-300 bg-clip-text text-transparent">
            电商商品海报智能生成
          </h1>
          <p className="text-xl text-gray-300 mb-8">上传商品，一键生成高端商业大片（高端水流环绕、蓝底高光台面）</p>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 pb-20">
        
        {/* Entry Points */}
        <section className="mb-12">
          <h2 className="text-2xl font-semibold mb-6">1. 选择商品主体数量</h2>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            {[1, 2, 3, 4, 5].map((count) => (
              <button
                key={count}
                onClick={() => handleCountChange(count)}
                className={`py-4 px-6 rounded-xl border-2 transition-all duration-300 ${
                  productCount === count 
                    ? 'border-blue-500 bg-blue-600/20 shadow-[0_0_15px_rgba(59,130,246,0.5)]' 
                    : 'border-gray-700 bg-gray-800 hover:border-gray-500'
                }`}
              >
                <div className="text-3xl mb-2">📸</div>
                <div className="font-medium">{count} 个商品</div>
              </button>
            ))}
          </div>
        </section>

        {/* Workspace */}
        <section className="bg-gray-800 rounded-2xl p-8 border border-gray-700 shadow-2xl">
          <h2 className="text-2xl font-semibold mb-6">2. 上传商品图片 & 微调指令</h2>
          
          <div className="grid md:grid-cols-2 gap-8">
            {/* Left Column: Upload & Matting */}
            <div className="space-y-6">
              <div className="border-2 border-dashed border-gray-600 rounded-xl p-8 text-center hover:border-blue-400 transition-colors">
                <input 
                  type="file" 
                  multiple 
                  accept="image/*" 
                  onChange={handleFileChange}
                  className="hidden" 
                  id="file-upload" 
                />
                <label htmlFor="file-upload" className="cursor-pointer flex flex-col items-center">
                  <span className="text-4xl mb-4">📤</span>
                  <span className="text-blue-400 font-medium hover:underline">点击或拖拽上传 {productCount} 张图片</span>
                  <span className="text-sm text-gray-500 mt-2">支持 JPG, PNG</span>
                </label>
              </div>

              {/* 上传图片预览 */}
              {files.length > 0 && (
                <div className="flex flex-wrap gap-4 mt-4">
                  {files.map((file, index) => (
                    <div key={index} className="w-24 h-24 rounded-lg overflow-hidden border border-gray-600 relative">
                      <img src={URL.createObjectURL(file)} alt="preview" className="w-full h-full object-cover" />
                      <span className="absolute top-1 right-1 bg-black/70 text-xs px-1.5 py-0.5 rounded">原图</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 新增：抠图按钮与预览区 */}
              {files.length > 0 && (
                 <div className="p-4 bg-gray-700/50 rounded-xl border border-gray-600 mt-6">
                    <div className="flex justify-between items-center mb-4">
                       <h3 className="text-lg font-medium text-blue-300">可选：AI 智能抠图</h3>
                       <button 
                         onClick={handleRemoveBg}
                         disabled={isRemovingBg}
                         className={`px-4 py-2 rounded-lg font-medium transition-all ${
                           isRemovingBg ? 'bg-gray-600 text-gray-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg'
                         }`}
                       >
                         {isRemovingBg ? '抠图中...' : '✨ 一键去背景'}
                       </button>
                    </div>
                    <p className="text-sm text-gray-400 mb-4">
                      如果您的商品图背景杂乱，建议先执行抠图。抠图后生成的商品海报边缘会更加干净。
                    </p>
                    
                    {/* 抠图结果预览 */}
                    {mattedImages.length > 0 && (
                      <div className="flex flex-wrap gap-4 p-4 bg-gray-900 rounded-lg checkered-bg">
                        {mattedImages.map((src, index) => (
                          <div key={index} className="w-24 h-24 rounded-lg overflow-hidden border border-indigo-500 relative bg-transparent">
                            <img src={src} alt="matted" className="w-full h-full object-contain" />
                            <span className="absolute top-1 right-1 bg-indigo-600/90 text-xs px-1.5 py-0.5 rounded">已抠图</span>
                          </div>
                        ))}
                      </div>
                    )}
                 </div>
              )}
            </div>

            {/* Right Column: Prompt & Generate */}
            <div className="space-y-6 flex flex-col">
              <textarea 
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                className="w-full h-40 bg-gray-900 border border-gray-600 rounded-xl p-4 text-white placeholder-gray-500 focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none"
                placeholder="请输入微调指令（如：增加一些青柠、冰块进行清爽氛围塑造）。&#10;注意：不要输入改变主体形态的指令。"
              ></textarea>
              
              <button 
                onClick={handleGenerate}
                disabled={isGenerating || files.length === 0}
                className={`w-full py-4 rounded-xl font-bold text-lg transition-all duration-300 flex items-center justify-center gap-2
                  ${isGenerating 
                    ? 'bg-gray-700 text-gray-400 cursor-not-allowed' 
                    : 'bg-gradient-to-r from-blue-600 to-teal-500 hover:from-blue-500 hover:to-teal-400 shadow-[0_0_20px_rgba(59,130,246,0.4)] hover:shadow-[0_0_30px_rgba(59,130,246,0.6)] text-white'
                  }`}
              >
                {isGenerating ? (
                  <>
                    <svg className="animate-spin -ml-1 mr-3 h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    正在生成高端海报中... (预计 10-30 秒)
                  </>
                ) : '✨ 生成海报'}
              </button>

              {/* 错误提示框 */}
              {errorMsg && (
                <div className="bg-red-900/50 border border-red-500 text-red-200 px-4 py-3 rounded-lg relative" role="alert">
                  <strong className="font-bold">生成失败: </strong>
                  <span className="block sm:inline">{errorMsg}</span>
                  <button onClick={() => setErrorMsg(null)} className="absolute top-0 bottom-0 right-0 px-4 py-3">
                    <svg className="fill-current h-6 w-6 text-red-400" role="button" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><title>Close</title><path d="M14.348 14.849a1.2 1.2 0 0 1-1.697 0L10 11.819l-2.651 3.029a1.2 1.2 0 1 1-1.697-1.697l2.758-3.15-2.759-3.152a1.2 1.2 0 1 1 1.697-1.697L10 8.183l2.651-3.031a1.2 1.2 0 1 1 1.697 1.697l-2.758 3.152 2.758 3.15a1.2 1.2 0 0 1 0 1.698z"/></svg>
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Result Section */}
        {resultImage && (
          <section className="mt-12 text-center animate-fade-in">
            <h2 className="text-3xl font-bold mb-8 text-transparent bg-clip-text bg-gradient-to-r from-teal-400 to-blue-500">
              🎉 生成成功
            </h2>
            <div className="relative inline-block rounded-2xl overflow-hidden shadow-[0_0_50px_rgba(59,130,246,0.3)] border-2 border-gray-700 group">
              <img src={resultImage} alt="Generated Poster" className="max-w-full h-auto md:max-w-2xl" />
              
              {/* Hover Download Overlay */}
              <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center">
                <a 
                  href={resultImage} 
                  download="product-poster.png"
                  className="bg-blue-600 hover:bg-blue-500 text-white px-8 py-3 rounded-full font-bold flex items-center gap-2 transform translate-y-4 group-hover:translate-y-0 transition-all"
                >
                  <span>⬇️</span> 下载海报
                </a>
              </div>
            </div>
          </section>
        )}
        
      </main>

      {/* 透明底图样式定义 */}
      <style>{`
        .checkered-bg {
          background-image: 
            linear-gradient(45deg, #374151 25%, transparent 25%), 
            linear-gradient(-45deg, #374151 25%, transparent 25%), 
            linear-gradient(45deg, transparent 75%, #374151 75%), 
            linear-gradient(-45deg, transparent 75%, #374151 75%);
          background-size: 20px 20px;
          background-position: 0 0, 0 10px, 10px -10px, -10px 0px;
        }
      `}</style>
    </div>
  );
}

export default App;