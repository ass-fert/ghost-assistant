/**
 * Copyright(c) Live2D Inc. All rights reserved.
 *
 * Use of this source code is governed by the Live2D Open Software license
 * that can be found at https://www.live2d.com/eula/live2d-open-software-license-agreement_en.html.
 */

#include "LAppMinimumDelegate.hpp"
#include <iostream>
#include <map>
#include <string>
#include <cmath>
#include <chrono>
#include <GLES2/gl2.h>
#include <CubismFramework.hpp>
#include <Id/CubismIdManager.hpp>
#include <Model/CubismModel.hpp>
#include "LAppMinimumView.hpp"
#include "LAppPal.hpp"
#include "LAppDefine.hpp"
#include "LAppMinimumLive2DManager.hpp"
#include "LAppTextureManager.hpp"
#include "JniBridgeC.hpp"

using namespace Csm;
using namespace std;
using namespace LAppDefine;

namespace {
    LAppMinimumDelegate* s_instance = nullptr;
    bool g_speaking = false;
    int g_emotion = 0;
    float g_mouth = 0.0f;
    std::map<std::string, float> g_params;
    std::chrono::steady_clock::time_point g_start = std::chrono::steady_clock::now();
}

void LAppMinimumDelegate::SetSpeaking(bool speaking)
{
    g_speaking = speaking;
    if (!speaking) g_mouth = 0.0f;
}

void LAppMinimumDelegate::SetEmotion(int emotion)
{
    g_emotion = emotion < 0 ? 0 : (emotion > 3 ? 3 : emotion);
}

void LAppMinimumDelegate::SetParam(const char* id, float value)
{
    if (id && id[0]) g_params[id] = value;
}

void LAppMinimumDelegate::SetModel(const char* directory)
{
    if (!directory || !directory[0]) return;
    g_mouth = 0.0f;
    g_params.clear();
    LAppMinimumLive2DManager::GetInstance()->ChangeModel(directory);
}

void LAppMinimumDelegate::SetModelPath(const char* absoluteDirectory)
{
    if (!absoluteDirectory || !absoluteDirectory[0]) return;
    g_mouth = 0.0f;
    g_params.clear();
    LAppMinimumLive2DManager::GetInstance()->ChangeModelPath(absoluteDirectory);
}

void LAppMinimumDelegate::ApplyOverrides(Csm::CubismModel* model)
{
    if (!model) return;
    Csm::CubismIdManager* ids = Csm::CubismFramework::GetIdManager();
    float mouth = g_mouth;
    if (g_speaking)
    {
        const double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - g_start).count();
        const float envelope = 0.5f + 0.5f * static_cast<float>(std::sin(t * 13.0));
        mouth = 0.2f + envelope * 0.55f;
    }
    // 不同模型参数集可能不同：不存在就跳过，避免越界写参数
    const auto apply = [&](const char* id, float value)
    {
        Csm::csmInt32 index = model->GetParameterIndex(ids->GetId(id));
        if (index >= 0) model->SetParameterValue(index, value);
    };
    apply("ParamMouthOpenY", mouth);
    static const float forms[4] = { 0.1f, 0.9f, -0.7f, -0.35f };
    apply("ParamMouthForm", forms[g_emotion]);

    // 程序化待机：多条互不同频的正弦叠加，幅度更大且任何时刻都在动（参数与 Web 端 Avatar 保持一致）
    const double idle = std::chrono::duration<double>(std::chrono::steady_clock::now() - g_start).count();
    const auto wave = [idle](double freq, double phase)
    {
        return static_cast<float>(std::sin(idle * freq + phase));
    };
    apply("ParamAngleX", 8.5f * wave(0.62, 0.0) + 3.8f * wave(1.37, 1.1));
    apply("ParamAngleY", 6.0f * wave(0.47, 0.8) + 3.0f * wave(1.13, 2.3));
    apply("ParamAngleZ", 3.6f * wave(0.35, 1.6) + 2.0f * wave(0.91, 0.2));
    apply("ParamBodyAngleX", 4.2f * wave(0.52, 0.4) + 1.8f * wave(1.21, 0.0));
    apply("ParamBodyAngleY", 2.6f * wave(0.41, 1.2) + 1.2f * wave(0.97, 0.6));
    apply("ParamBodyAngleZ", 2.8f * wave(0.31, 2.1) + 1.5f * wave(0.77, 0.9));
    apply("ParamBreath", 0.5f + 0.5f * wave(1.25, 0.0));
    const double blinkPhase = std::fmod(idle, 4.3);
    float eyeOpen = 1.0f;
    if (blinkPhase > 4.06 && blinkPhase < 4.22)
    {
        eyeOpen = 0.0f;
    }
    else if (blinkPhase >= 4.0 && blinkPhase <= 4.06)
    {
        eyeOpen = 1.0f - static_cast<float>((blinkPhase - 4.0) / 0.06);
    }
    else if (blinkPhase >= 4.22 && blinkPhase <= 4.28)
    {
        eyeOpen = static_cast<float>((blinkPhase - 4.22) / 0.06);
    }
    apply("ParamEyeLOpen", eyeOpen);
    apply("ParamEyeROpen", eyeOpen);

    for (std::map<std::string, float>::iterator it = g_params.begin(); it != g_params.end(); ++it)
    {
        apply(it->first.c_str(), it->second);
    }
}

LAppMinimumDelegate* LAppMinimumDelegate::GetInstance()
{
    if (!s_instance)
    {
        s_instance = new LAppMinimumDelegate();
    }

    return s_instance;
}

void LAppMinimumDelegate::ReleaseInstance()
{
    if (s_instance)
    {
        delete s_instance;
    }

    s_instance = nullptr;
}


void LAppMinimumDelegate::OnStart()
{
    _textureManager = new LAppTextureManager();
    _view = new LAppMinimumView();
    LAppPal::UpdateTime();
}

void LAppMinimumDelegate::OnPause()
{

}

void LAppMinimumDelegate::OnStop()
{
    if (_view)
    {
        delete _view;
        _view = nullptr;
    }
    if (_textureManager)
    {
        delete _textureManager;
        _textureManager = nullptr;
    }

    // リソースを解放
    LAppMinimumLive2DManager::ReleaseInstance();

    CubismFramework::Dispose();
}

void LAppMinimumDelegate::OnDestroy()
{
    ReleaseInstance();
}

void LAppMinimumDelegate::Run()
{
    // 時間更新
    LAppPal::UpdateTime();

    // 画面の初期化
    glClearColor(0.965f, 0.957f, 0.984f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    glClearDepthf(1.0f);

    //描画更新
    if (_view)
    {
        _view->Render();
    }

    if(!_isActive)
    {
        JniBridgeC::MoveTaskToBack();
    }
}

void LAppMinimumDelegate::OnSurfaceCreate()
{
    //テクスチャサンプリング設定
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);

    //透過設定
    glEnable(GL_BLEND);
    glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);

    //Initialize cubism
    CubismFramework::Initialize();
}

void LAppMinimumDelegate::OnSurfaceChanged(float width, float height)
{
    glViewport(0, 0, width, height);
    _width = width;
    _height = height;

    //AppViewの初期化
    _view->Initialize(width, height);
    _view->InitializeSprite();
    // オフスクリーンのサイズ変更
    LAppMinimumLive2DManager::GetInstance()->SetRenderTargetSize(width, height);

    _isActive = true;
}

LAppMinimumDelegate::LAppMinimumDelegate():
    _cubismOption(),
    _captured(false),
    _mouseX(0.0f),
    _mouseY(0.0f),
    _isActive(true),
    _textureManager(nullptr),
    _view(nullptr)
{
    // setup view
    int width,height;
    glViewport(0, 0, width, height);
    _width = width;
    _height = height;

    // Setup Cubism
    _cubismOption.LogFunction = LAppPal::PrintMessageLn;
    _cubismOption.LoggingLevel = LAppDefine::CubismLoggingLevel;
    _cubismOption.LoadFileFunction = LAppPal::LoadFileAsBytes;
    _cubismOption.ReleaseBytesFunction = LAppPal::ReleaseBytes;
    CubismFramework::CleanUp();
    CubismFramework::StartUp(&_cubismAllocator, &_cubismOption);
}

LAppMinimumDelegate::~LAppMinimumDelegate()
{
}

void LAppMinimumDelegate::OnTouchBegan(double x, double y)
{
    _mouseX = static_cast<float>(x);
    _mouseY = static_cast<float>(y);

    if (_view)
    {
        _captured = true;
        _view->OnTouchesBegan(_mouseX, _mouseY);
    }
}

void LAppMinimumDelegate::OnTouchEnded(double x, double y)
{
    _mouseX = static_cast<float>(x);
    _mouseY = static_cast<float>(y);

    if (_view)
    {
        _captured = false;
        _view->OnTouchesEnded(_mouseX, _mouseY);
    }
}

void LAppMinimumDelegate::OnTouchMoved(double x, double y)
{
    _mouseX = static_cast<float>(x);
    _mouseY = static_cast<float>(y);

    if (_captured && _view)
    {
        _view->OnTouchesMoved(_mouseX, _mouseY);
    }
}
