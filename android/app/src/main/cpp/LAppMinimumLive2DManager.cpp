/**
 * Copyright(c) Live2D Inc. All rights reserved.
 *
 * Use of this source code is governed by the Live2D Open Software license
 * that can be found at https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html.
 */

#include "LAppMinimumLive2DManager.hpp"
#include <string>
#include <GLES2/gl2.h>
#include <Rendering/CubismRenderer.hpp>
#include <Rendering/OpenGL/CubismOffscreenManager_OpenGLES2.hpp>
#include "LAppPal.hpp"
#include "LAppDefine.hpp"
#include "LAppMinimumDelegate.hpp"
#include "LAppMinimumModel.hpp"
#include "LAppMinimumView.hpp"

using namespace Csm;
using namespace LAppDefine;
using namespace std;

namespace {
    LAppMinimumLive2DManager* s_instance = nullptr;
}

LAppMinimumLive2DManager* LAppMinimumLive2DManager::GetInstance()
{
    if (!s_instance)
    {
        s_instance = new LAppMinimumLive2DManager();
    }

    return s_instance;
}

void LAppMinimumLive2DManager::ReleaseInstance()
{
    if (s_instance)
    {
        delete s_instance;
    }

    s_instance = nullptr;
}

LAppMinimumLive2DManager::LAppMinimumLive2DManager()
{
    _viewMatrix = new CubismMatrix44();
    LoadModel(_modelDirectoryName);
}

LAppMinimumLive2DManager::~LAppMinimumLive2DManager()
{
    ReleaseModel();
    delete _viewMatrix;
    Csm::Rendering::CubismOffscreenManager_OpenGLES2::ReleaseInstance();
}

void LAppMinimumLive2DManager::ReleaseModel()
{
    delete _model;
    _model = nullptr;
}

void LAppMinimumLive2DManager::ChangeModel(const char* modelDirectoryName)
{
    if (!modelDirectoryName || !modelDirectoryName[0]) return;
    if (_model)
    {
        delete _model;
        _model = nullptr;
    }
    LoadModel(std::string(modelDirectoryName));
    if (_model)
    {
        const int width = LAppMinimumDelegate::GetInstance()->GetWindowWidth();
        const int height = LAppMinimumDelegate::GetInstance()->GetWindowHeight();
        if (width > 0 && height > 0)
        {
            _model->SetRenderTargetSize(static_cast<csmUint32>(width), static_cast<csmUint32>(height));
        }
    }
}

void LAppMinimumLive2DManager::ChangeModelPath(const char* absoluteDirectory)
{
    if (!absoluteDirectory || !absoluteDirectory[0]) return;
    std::string directory(absoluteDirectory);
    if (directory.back() != '/') directory += '/';
    std::string name = directory.substr(0, directory.size() - 1);
    const size_t slash = name.find_last_of('/');
    if (slash != std::string::npos) name = name.substr(slash + 1);
    if (name.empty()) return;

    if (_model)
    {
        delete _model;
        _model = nullptr;
    }
    SetAssetDirectory(directory);
    _model = new LAppMinimumModel(name, _currentModelDirectory);
    static_cast<LAppMinimumModel*>(_model)->SetupModel();

    if (_model)
    {
        const int width = LAppMinimumDelegate::GetInstance()->GetWindowWidth();
        const int height = LAppMinimumDelegate::GetInstance()->GetWindowHeight();
        if (width > 0 && height > 0)
        {
            _model->SetRenderTargetSize(static_cast<csmUint32>(width), static_cast<csmUint32>(height));
        }
    }
}

LAppMinimumModel* LAppMinimumLive2DManager::GetModel() const
{
    return _model;
}

void LAppMinimumLive2DManager::SetRenderTargetSize(csmUint32 width, csmUint32 height)
{
    if (_model)
    {
        _model->SetRenderTargetSize(width, height);
    }
}

void LAppMinimumLive2DManager::OnDrag(csmFloat32 x, csmFloat32 y) const
{
    LAppMinimumModel* model = GetModel();
    model->SetDragging(x, y);
}

void LAppMinimumLive2DManager::OnUpdate() const
{
    int width = LAppMinimumDelegate::GetInstance()->GetWindowWidth();
    int height = LAppMinimumDelegate::GetInstance()->GetWindowHeight();

    // モデルで使用するオフスクリーン管理の開始処理
    Csm::Rendering::CubismOffscreenManager_OpenGLES2::GetInstance()->BeginFrameProcess();

    CubismMatrix44 projection;

    LAppMinimumModel* model = GetModel();

    float displayRatio = static_cast<float>(height) / static_cast<float>(width);
    float canvasRatio = model->GetModel()->GetCanvasHeight() / model->GetModel()->GetCanvasWidth();
    if (canvasRatio < displayRatio)
    {
        // 横に長いモデルを縦長ウィンドウに表示する際モデルの横サイズでscaleを算出する
        model->GetModelMatrix()->SetWidth(2.0f);
        projection.Scale(1.0f, static_cast<float>(width) / static_cast<float>(height));
    }
    else
    {
        model->GetModelMatrix()->SetHeight(2.0f);
        projection.Scale(static_cast<float>(height) / static_cast<float>(width), 1.0f);
    }

    // 必要があればここで乗算
    if (_viewMatrix)
    {
        projection.MultiplyByMatrix(_viewMatrix);
    }

    // モデル1体描画前コール
    LAppMinimumDelegate::GetInstance()->GetView()->PreModelDraw(*model);

    // 外部（JS ブリッジ）からのパラメータ上書きを適用
    LAppMinimumDelegate::GetInstance()->ApplyOverrides(model->GetModel());

    model->Update();
    model->Draw(projection);///< 参照渡しなのでprojectionは変質する

    // モデル1体描画前コール
    LAppMinimumDelegate::GetInstance()->GetView()->PostModelDraw(*model);

    // モデルで使用するオフスクリーン管理の終了処理
    Csm::Rendering::CubismOffscreenManager_OpenGLES2::GetInstance()->EndFrameProcess();
    // もし余っているオフスクリーンのリソースを解放したい場合行う処理
    Csm::Rendering::CubismOffscreenManager_OpenGLES2::GetInstance()->ReleaseStaleRenderTextures();
}

void LAppMinimumLive2DManager::SetAssetDirectory(const std::string &path)
{
    _currentModelDirectory = path;
}

void LAppMinimumLive2DManager::LoadModel(const std::string modelDirectoryName)
{
    // モデルのディレクトリを指定
    SetAssetDirectory(LAppDefine::ResourcesPath + modelDirectoryName + "/");

    // モデルデータの新規生成
    _model = new LAppMinimumModel(modelDirectoryName, _currentModelDirectory);

    // モデルデータの読み込み及び生成とセットアップを行う
    static_cast<LAppMinimumModel*>(_model)->SetupModel();
}


